"""Booking-time models on small synthetic data: leakage, training-only fitting, exports."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

import build_exports
import numpy as np
import pytest
import train_models
from conftest import LoadRows, Row, cancelled, diverted, flight
from sklearn.exceptions import ConvergenceWarning
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline

from flight_check import config, exports, modeling
from flight_check import export_schemas as schemas
from flight_check.cleaning import LEAKAGE_COLUMNS
from flight_check.modeling import INDEX, NAMES, TARGETS, TEST, TRAIN, Split

LATE, SEVERE = TARGETS
TINY = {"max_iter": 10, "learning_rate": 0.2, "max_leaf_nodes": 4, "min_samples_leaf": 5}
GRID = {"a": TINY, "b": TINY | {"max_iter": 3}}


def make_split(n: int = 2_000, seed: int = 0) -> Split:
    """Flights whose lateness depends on the hour, the carrier and one destination."""
    rng = np.random.default_rng(seed)
    x = np.empty((n, len(NAMES)), dtype=np.float32)
    x[:, INDEX["carrier"]] = rng.integers(0, 4, n)
    x[:, INDEX["origin_airport_id"]] = rng.choice([10397, 13930], n)
    x[:, INDEX["dest_airport_id"]] = rng.choice([14027, 14843, 12173], n, p=[0.8, 0.15, 0.05])
    x[:, INDEX["month"]] = rng.integers(1, 13, n)
    x[:, INDEX["day_of_week"]] = rng.integers(1, 8, n)
    x[:, INDEX["departure_hour"]] = rng.integers(5, 23, n)
    x[:, INDEX["distance"]] = rng.integers(200, 2_500, n)
    x[:, INDEX["scheduled_minutes"]] = x[:, INDEX["distance"]] / 8 + 40
    score = 0.15 * (x[:, INDEX["departure_hour"]] - 18) + 0.3 * x[:, INDEX["carrier"]]
    score += 0.8 * (x[:, INDEX["dest_airport_id"]] == 14843)
    y = (rng.random(n) < 1 / (1 + np.exp(-score))).astype(np.int8)
    return Split(x, y, rng.integers(202501, 202553, n))


# --- Leakage ---
def test_model_features_are_known_at_booking() -> None:
    modeling.check_features(modeling.FEATURES)
    assert not set(NAMES) & LEAKAGE_COLUMNS


@pytest.mark.parametrize("column", sorted(LEAKAGE_COLUMNS))
def test_every_post_flight_column_is_rejected(column: str) -> None:
    named = modeling.Feature(column, "f.distance", "schedule", "x", False)
    hidden = modeling.Feature("harmless", f"COALESCE(f.{column}, 0)", "schedule", "x", False)
    for feature in (named, hidden):
        with pytest.raises(modeling.LeakageError):
            modeling.check_features([*modeling.FEATURES, feature])


def test_loading_refuses_a_leaking_feature(
    load_rows: LoadRows, monkeypatch: pytest.MonkeyPatch
) -> None:
    con = load_rows([flight()], prepare=False)
    modeling.prepare(con)
    leak = modeling.Feature("late_start", "f.dep_delay", "schedule", "x", False)
    monkeypatch.setattr(modeling, "FEATURES", (*modeling.FEATURES, leak))
    with pytest.raises(modeling.LeakageError, match="dep_delay"):
        modeling.load_split(con, LATE, TRAIN)


# --- Rows ---
def test_rows_with_unknown_outcomes_are_dropped(load_rows: LoadRows) -> None:
    no_record = flight() | {"ArrTime": "", "ArrDelay": "", "ArrDel15": "", "ActualElapsedTime": ""}
    rows = [flight(), flight(delay=20), flight(delay=200), cancelled(), diverted(200), no_record]
    con = load_rows(rows, prepare=False)
    modeling.prepare(con)
    assert sorted(modeling.load_split(con, LATE, TRAIN).y) == [0, 1, 1]
    assert sorted(modeling.load_split(con, SEVERE, TRAIN).y) == [0, 0, 1, 1]
    counts = modeling.count_rows(con, TRAIN)
    assert (counts["flights"], counts["cancelled"], counts["diverted"]) == (6, 1, 1)
    assert counts["no_arrival_record"] == 1


def test_split_is_by_year_and_stops_in_october(load_rows: LoadRows) -> None:
    days = ("2025-01-01", "2025-12-31", "2026-01-01", "2026-10-31", "2026-11-01")
    con = load_rows([flight(day=day) for day in days], prepare=False)
    modeling.prepare(con)
    train, test = (modeling.load_split(con, LATE, year) for year in (TRAIN, TEST))
    assert sorted(train.x[:, INDEX["month"]]) == [1, 12]
    assert sorted(test.x[:, INDEX["month"]]) == [1, 10]


def test_mergers_and_renames_do_not_create_new_categories(load_rows: LoadRows) -> None:
    rows = [
        flight(day="2025-03-01", route="ATL-PBI", carrier="HA"),
        flight(day="2026-08-02", route="ATL-DJT", carrier="AS"),
    ]
    con = load_rows(rows, prepare=False)
    modeling.prepare(con)
    before, after = (modeling.load_split(con, LATE, year).x[0] for year in (TRAIN, TEST))
    assert modeling.CARRIERS[int(before[INDEX["carrier"]])] == "AS+HA"
    for name in ("carrier", "dest_airport_id"):
        assert before[INDEX[name]] == after[INDEX[name]]
    assert before[INDEX["dest_airport_id"]] == 14027


def test_unknown_carrier_stops_the_run(load_rows: LoadRows) -> None:
    con = load_rows([flight(carrier="XX")], prepare=False)
    modeling.prepare(con)
    with pytest.raises(ValueError, match="carrier"):
        modeling.load_split(con, LATE, TRAIN)


def test_implausible_test_schedules_stay_in_as_missing(load_rows: LoadRows) -> None:
    """Judged against the 2025 median, however many 2026 flights look the same."""
    rows = [flight(CRSElapsedTime="200.00")] * 30
    rows += [flight(day="2026-01-15", CRSElapsedTime="700.00")] * 80
    rows += [flight(day="2026-01-15", CRSElapsedTime="210.00")]
    con = load_rows(rows, prepare=False)
    modeling.prepare(con)
    minutes = modeling.load_split(con, LATE, TEST).x[:, INDEX["scheduled_minutes"]]
    assert (len(minutes), int(np.isnan(minutes).sum())) == (81, 80)
    assert modeling.count_rows(con, TEST)["implausible_schedule"] == 80


# --- Encoders and models ---
def test_other_category_takes_rare_and_unseen_values() -> None:
    train = np.repeat(np.arange(1_000, 1_400), np.arange(1, 401))[:, None].astype(np.float32)
    encoder = modeling.TopCategoryEncoder().fit(train)
    codes = encoder.transform(train)
    assert len(np.unique(codes)) == config.MODEL_MAX_CATEGORIES == 255
    assert codes.max() == 254
    rare, common, unseen = encoder.transform(np.array([[1_000], [1_399], [9_999]], np.float32))
    assert (rare[0], unseen[0]) == (0, 0)
    assert common[0] == 254


def test_boosted_model_accepts_unseen_destinations_and_missing_minutes() -> None:
    train = make_split()
    model = modeling.boosted_pipeline(NAMES, TINY).fit(train.x, train.y)
    x = train.x[:50].copy()
    x[:, INDEX["dest_airport_id"]] = 99_999
    x[:, INDEX["scheduled_minutes"]] = np.nan
    p = modeling.predict(model, x, chunk=7)
    assert p.shape == (50,)
    assert ((p > 0) & (p < 1)).all()


def test_centering_keeps_probabilities_and_makes_zero_average() -> None:
    train = make_split()
    plain = modeling.logistic_pipeline(NAMES).fit(train.x, train.y)
    centered, counts = modeling.fit_logistic(NAMES, train)
    assert modeling.predict(centered, train.x) == pytest.approx(modeling.predict(plain, train.x))
    start = 0
    for n in counts:
        values = centered[-1].coef_[0, start : start + len(n)]
        assert np.average(values, weights=n) == pytest.approx(0, abs=1e-9)
        start += len(n)


def test_unconverged_logistic_model_is_an_error(monkeypatch: pytest.MonkeyPatch) -> None:
    columns = modeling.logistic_pipeline(NAMES)[0]
    short = make_pipeline(columns, LogisticRegression(solver="newton-cholesky", max_iter=1))
    monkeypatch.setattr(modeling, "logistic_pipeline", lambda _: short)
    with pytest.raises(ConvergenceWarning):
        modeling.fit_logistic(NAMES, make_split())


def test_exported_numbers_reproduce_the_model() -> None:
    model, counts = modeling.fit_logistic(NAMES, make_split())
    intercept, rows = modeling.breakdown(model, counts)
    test = make_split(seed=1)
    test.x[:20, INDEX["dest_airport_id"]] = 99_999  # contributes 0 on both sides
    exported = modeling.breakdown_probability(intercept, rows, test.x)
    assert exported == pytest.approx(modeling.predict(model, test.x), abs=1e-4)
    assert {row[0] for row in rows} == set(NAMES) - {"distance", "scheduled_minutes"}


def test_wrong_breakdown_stops_the_run(
    load_rows: LoadRows, monkeypatch: pytest.MonkeyPatch
) -> None:
    con = load_rows(synthetic_rows(), prepare=False)
    monkeypatch.setattr(modeling, "MAX_BREAKDOWN_ERROR", -1.0)
    with pytest.raises(RuntimeError, match="breakdown differs"):
        modeling.build_model_eval(con, GRID)


# --- Scores ---
def test_scores_by_hand() -> None:
    y = np.array([0, 0, 1, 1])
    found = modeling.scores(y, np.array([0.1, 0.4, 0.35, 0.8]), prior=0.5)
    assert found["roc_auc"] == 0.75
    assert found["brier"] == pytest.approx((0.01 + 0.16 + 0.4225 + 0.04) / 4, abs=1e-5)
    assert found["brier_skill"] == pytest.approx(1 - found["brier"] / 0.25, abs=1e-4)
    assert modeling.scores(y, np.full(4, 0.5), prior=0.5)["brier_skill"] == 0


def test_one_outcome_gives_null_not_an_error() -> None:
    found = modeling.scores(np.zeros(5, dtype=int), np.full(5, 0.2), prior=0.2)
    assert (found["roc_auc"], found["pr_auc"]) == (None, None)


def test_calibration_uses_quantiles_and_keeps_ties_together() -> None:
    rng = np.random.default_rng(0)
    p = rng.random(1_000) ** 4 * 0.1  # crowded near zero, like the severe target
    y = (rng.random(1_000) < p).astype(int)
    assert [row[-1] for row in modeling.calibration_rows(y, p)] == [100] * 10
    p[:650] = 0.03
    rows = modeling.calibration_rows(y, p)
    assert sum(row[-1] for row in rows) == 1_000
    assert sum(row[1] <= 0.03 <= row[2] for row in rows) == 1
    assert [row[0] for row in rows] == list(range(1, len(rows) + 1))
    assert len(modeling.calibration_rows(y, np.full(1_000, 0.2))) == 1


def test_importance_is_repeatable_and_finds_the_signal(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(config, "IMPORTANCE_ROWS", 800)
    train = make_split()
    model = modeling.boosted_pipeline(NAMES, TINY).fit(train.x, train.y)
    rows = modeling.importance_rows(model, NAMES, make_split(seed=1))
    assert rows == modeling.importance_rows(model, NAMES, make_split(seed=1))
    assert rows[0][0] == "departure_hour"
    groups = [row[0] for row in rows]
    assert groups.count("distance_and_scheduled_minutes") == 1
    assert len(groups) == 7


def test_hours_map_to_the_project_windows() -> None:
    windows = modeling._window_of_hour()
    assert len(windows) == 24
    assert (windows[4], windows[5], windows[9]) == ("late_night", "early_morning", "midday")
    assert (windows[20], windows[21]) == ("afternoon_evening", "late_night")


# --- The whole run ---
def synthetic_rows(flip_test_year: bool = False) -> list[Row]:
    """About 45 flights a month; evening flights are late. Spirit stops in May 2026."""
    rows = []
    for month in range(22):
        year, number = TRAIN + month // 12, month % 12 + 1
        for i in range(45):
            carrier = ("DL", "UA", "AS" if year == TEST or i % 2 else "HA", "NK")[i % 4]
            if carrier == "NK" and (year, number) >= (TEST, 5):
                carrier = "WN"
            day = f"{year}-{number:02d}-{i % 28 + 1:02d}"
            hour = 6 + i % 15
            late = hour >= 16 or i % 11 == 0
            if flip_test_year and year == TEST:
                late = not late
            delay = (200 if i % 9 == 0 else 60) if late else 0
            route = ("ATL-SJU", "ORD-ATL", "ATL-ORD")[i % 3]
            clock = {"CRSDepTime": f"{hour:02d}00"}
            rows.append(
                cancelled(day=day, route=route, carrier=carrier, **clock)
                if i % 15 == 14
                else flight(day=day, route=route, carrier=carrier, delay=delay, **clock)
            )
    rows.append(flight(day="2026-03-01", route="ATL-GUM"))  # a destination new in 2026
    return rows


def test_nothing_is_learned_from_test_flights(load_rows: LoadRows, tmp_path: Path) -> None:
    results = []
    for flip in (False, True):
        (tmp_path / "test.duckdb").unlink(missing_ok=True)
        con = load_rows(synthetic_rows(flip), prepare=False)
        results.append(modeling.build_model_eval(con, GRID))
        con.close()
    first, second = results
    assert first.risk_breakdown == second.risk_breakdown
    assert first.tuning == second.tuning
    predicted = [[r["mean_predicted_rate"] for r in x.metrics.records()] for x in results]
    observed = [[r["observed_rate"] for r in x.metrics.records()] for x in results]
    assert predicted[0][:9] == predicted[1][:9]
    assert observed[0] != observed[1]


def test_cli_writes_a_valid_file_that_survives_a_rebuild(
    load_rows: LoadRows, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    load_rows(synthetic_rows(), prepare=False).close()
    db, out = tmp_path / "test.duckdb", tmp_path / "site" / "exports"
    before = hashlib.sha256(db.read_bytes()).hexdigest()
    build = modeling.build_model_eval
    monkeypatch.setattr(modeling, "build_model_eval", lambda con: build(con, GRID))
    args = ["--db", str(db), "--out", str(out)]
    assert train_models.main(args) == 0
    path = out / config.MODEL_EVAL_NAME
    text = path.read_text()
    result = schemas.ModelEvalFile.model_validate(json.loads(text))

    metrics = result.metrics.records()
    assert len(metrics) == 2 * (1 + 2 * 3 + 2)  # dummy, two models by three sets, two reruns
    assert {row["model"] for row in metrics} == {"dummy", "logistic", "boosted"}
    assert all(row["brier_skill"] == 0 for row in metrics if row["model"] == "dummy")
    best = [r for r in metrics if r["target"] == LATE.name and r["features"] == "all"]
    assert all(row["roc_auc"] > 0.8 for row in best)
    assert len(result.ablation.rows) == 2 * 2 * 2 * 2
    slices = {(row["slice_type"], row["slice"]) for row in result.slices.records()}
    assert {("carrier", "NK"), ("scope", "without_NK")} <= slices
    assert ("scope", "destination_not_in_training") in slices
    assert result.metadata["split"]["rows"][str(TEST)]["destination_not_in_training"] == 1
    assert "quantile" in result.metadata["calibration"]
    assert "N100XX" not in text

    assert build_exports.main(args) == 0
    assert path.read_text() == text
    assert (out / "airports.json").exists()
    assert hashlib.sha256(db.read_bytes()).hexdigest() == before
    assert [p.name for p in out.parent.iterdir()] == ["exports"]


def test_published_tail_number_blocks_the_file(
    load_rows: LoadRows, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    load_rows(synthetic_rows(), prepare=False).close()
    monkeypatch.setattr(exports, "published_tails", lambda *_: ["N100XX"])
    build = modeling.build_model_eval
    monkeypatch.setattr(modeling, "build_model_eval", lambda con: build(con, GRID))
    args = ["--db", str(tmp_path / "test.duckdb"), "--out", str(tmp_path / "out")]
    assert train_models.main(args) == 1
    assert not (tmp_path / "out").exists()
