"""Booking-time models of late, cancelled and severely delayed flights.

Train on 2025, test once on January-October 2026. Every feature is known when a ticket is booked,
and everything learned from data (categories, scaling, medians, settings) comes from 2025 only.
"""

from __future__ import annotations

import logging
import re
import warnings
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, NamedTuple

import duckdb
import numpy as np
import sklearn
from numpy.typing import NDArray
from scipy.linalg import LinAlgWarning
from sklearn.base import BaseEstimator, TransformerMixin
from sklearn.compose import ColumnTransformer
from sklearn.dummy import DummyClassifier
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.exceptions import ConvergenceWarning
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score
from sklearn.pipeline import Pipeline, make_pipeline
from sklearn.preprocessing import OneHotEncoder, StandardScaler

from flight_check import config
from flight_check import export_schemas as schemas
from flight_check.cleaning import LEAKAGE_COLUMNS, MACRO_SQL
from flight_check.exports import group_sql

log = logging.getLogger(__name__)
Con = duckdb.DuckDBPyConnection
Floats = NDArray[np.floating[Any]]
Ints = NDArray[np.integer[Any]]

TRAIN, TEST = config.MODEL_TRAIN_YEAR, config.MODEL_TEST_YEAR
CARRIERS = tuple(
    sorted({config.CARRIER_GROUPS.get(c, c) for c in ("AA", "AS", "B6", "DL", "F9", "G4", "HA",
                                                       "NK", "UA", "WN")})
)  # fmt: skip


class LeakageError(ValueError):
    """A feature uses something that is only known after departure."""


# --- Features ---
class Feature(NamedTuple):
    """One model input: its name, its SQL over ``flights AS f``, and its groups."""

    name: str
    sql: str
    group: str  # "carrier" or "schedule"
    shuffled_with: str  # features sharing this label are shuffled together
    categorical: bool


_CARRIER_CODE = " ".join(f"WHEN '{name}' THEN {i}" for i, name in enumerate(CARRIERS))
FEATURES = (
    Feature("carrier", f"CASE {group_sql('f.marketing_airline')} {_CARRIER_CODE} END",
            "carrier", "carrier", True),
    Feature("origin_airport_id", "f.origin_airport_id", "schedule", "origin", True),
    Feature("dest_airport_id", "f.dest_airport_id", "schedule", "destination", True),
    Feature("month", "MONTH(f.flight_date)", "schedule", "month", True),
    Feature("day_of_week", "ISODOW(f.flight_date)", "schedule", "day_of_week", True),
    Feature("departure_hour", "f.crs_dep_minute // 60", "schedule", "departure_hour", True),
    Feature("distance", "f.distance", "schedule", "distance_and_scheduled_minutes", False),
    # Implausible schedules become missing, judged against route medians from the training year.
    Feature("scheduled_minutes",
            "CASE WHEN is_plausible_schedule(f.crs_elapsed_time, f.distance, m.route_median) "
            "THEN f.crs_elapsed_time END",
            "schedule", "distance_and_scheduled_minutes", False),
)  # fmt: skip
NAMES = tuple(feature.name for feature in FEATURES)
INDEX = {name: i for i, name in enumerate(NAMES)}
FEATURE_SETS = {
    "carrier": tuple(f.name for f in FEATURES if f.group == "carrier"),
    "schedule": tuple(f.name for f in FEATURES if f.group == "schedule"),
    "all": NAMES,
}
MAX_BREAKDOWN_ERROR = 1e-4  # between the exported breakdown and the model, as a probability
# The site does not know a route's scheduled minutes, so the logistic model does without them.
LOGISTIC_EXCLUDES = ("scheduled_minutes",)


def check_features(features: Sequence[Feature]) -> None:
    """Raise if a feature's name or SQL mentions any post-flight column."""
    banned = {column.lower() for column in LEAKAGE_COLUMNS}
    for feature in features:
        words = set(re.findall(r"\w+", f"{feature.name} {feature.sql}".lower()))
        if words & banned:
            raise LeakageError(f"{feature.name} uses {', '.join(sorted(words & banned))}")


# --- Targets and rows ---
class Target(NamedTuple):
    """An outcome and the flights for which it is known."""

    name: str
    label: str
    known: str
    definition: str


TARGETS = (
    Target(
        "is_delay_15",
        "f.is_delay_15",
        "NOT f.cancelled AND NOT f.diverted AND f.arr_delay IS NOT NULL",
        "Arrived 15+ minutes late, among completed flights with an arrival record.",
    ),
    Target(
        "is_severe_3hr_or_cancel",
        "f.is_severe_3hr_or_cancel",
        "NOT f.diverted AND (f.cancelled OR f.arr_delay IS NOT NULL)",
        "Cancelled or arrived 3+ hours late. Diverted flights and flights with no arrival record "
        "are left out.",
    ),
)


@dataclass
class Split:
    """Model inputs for one target and year. ``week`` is only for resampling, never a feature."""

    x: Floats
    y: Ints
    week: Ints

    def only(self, mask: NDArray[np.bool_]) -> Split:
        """The rows where ``mask`` is true."""
        return Split(self.x[mask], self.y[mask], self.week[mask])


def prepare(con: Con) -> None:
    """Create the temporary tables that ``load_split`` reads."""
    for statement in MACRO_SQL:
        con.execute(statement)
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE model_origins AS
        SELECT airport_id FROM airport_departures
        WHERE volume_rank <= {config.TOP_AIRPORTS_LIMIT}"""
    )
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE model_route_medians AS
        SELECT origin_airport_id, dest_airport_id, MEDIAN(crs_elapsed_time) AS route_median
        FROM flights
        WHERE YEAR(flight_date) = {TRAIN}
            AND is_plausible_schedule(crs_elapsed_time, distance, NULL)
        GROUP BY ALL HAVING COUNT(*) >= {config.MIN_SAMPLE_SIZE}"""
    )


def _in_scope(year: int) -> str:
    months = "" if year == TRAIN else " AND MONTH(f.flight_date) <= 10"
    return (
        f"YEAR(f.flight_date) = {year}{months} "
        "AND f.origin_airport_id IN (SELECT airport_id FROM model_origins)"
    )


def load_split(con: Con, target: Target, year: int) -> Split:
    """Load one target's rows as compact arrays, always in the same order."""
    check_features(FEATURES)
    columns = ", ".join(f"CAST({f.sql} AS FLOAT) AS {f.name}" for f in FEATURES)
    [(threads,)] = con.execute("SELECT current_setting('threads')").fetchall()
    con.execute("SET threads = 1")  # joins on several threads can return rows in any order
    try:
        data = con.execute(
            f"""SELECT {columns}, CAST({target.label} AS TINYINT) AS y,
                CAST(ISOYEAR(f.flight_date) * 100 + WEEK(f.flight_date) AS INTEGER) AS week
            FROM flights AS f LEFT JOIN model_route_medians AS m
                USING (origin_airport_id, dest_airport_id)
            WHERE {_in_scope(year)} AND {target.known}"""
        ).fetchnumpy()
    finally:
        con.execute(f"SET threads = {threads}")
    x = np.empty((len(data["y"]), len(NAMES)), dtype=np.float32)
    for i, name in enumerate(NAMES):
        x[:, i] = np.ma.filled(data.pop(name), np.nan)
    for name in set(NAMES) - {"distance", "scheduled_minutes"}:
        if np.isnan(x[:, INDEX[name]]).any():
            raise ValueError(f"{name} is missing or not recognised for some {year} flights")
    return Split(x, np.asarray(data["y"]), np.asarray(data["week"]))


def count_rows(con: Con, year: int) -> dict[str, int]:
    """Flights in scope, and why some are left out of a target or lose a value."""
    result = con.execute(
        f"""SELECT COUNT(*) AS flights,
            COUNT(*) FILTER (f.cancelled) AS cancelled,
            COUNT(*) FILTER (f.diverted) AS diverted,
            COUNT(*) FILTER (NOT f.cancelled AND NOT f.diverted AND f.arr_delay IS NULL)
                AS no_arrival_record,
            COUNT(*) FILTER (NOT is_plausible_schedule(
                f.crs_elapsed_time, f.distance, m.route_median)) AS implausible_schedule,
            COUNT(*) FILTER (f.dest_airport_id NOT IN (
                SELECT dest_airport_id FROM flights WHERE YEAR(flight_date) = {TRAIN}
                    AND origin_airport_id IN (SELECT airport_id FROM model_origins)))
                AS destination_not_in_training
        FROM flights AS f LEFT JOIN model_route_medians AS m
            USING (origin_airport_id, dest_airport_id)
        WHERE {_in_scope(year)}"""
    )
    names = [item[0] for item in result.description]
    return dict(zip(names, result.fetchall()[0], strict=True))


# --- Models ---
class TopCategoryEncoder(TransformerMixin, BaseEstimator):
    """Number each column's most frequent training categories from 1; everything else is 0.

    Code 0 is "other": rare training categories and any category first seen later.
    """

    def __init__(self, max_categories: int = config.MODEL_MAX_CATEGORIES) -> None:
        self.max_categories = max_categories

    def fit(self, x: Floats, y: object = None) -> TopCategoryEncoder:
        """Learn the categories to keep."""
        self.kept_: list[Floats] = []
        for column in np.asarray(x).T:
            values, counts = np.unique(column, return_counts=True)
            order = np.lexsort((values, -counts))[: self.max_categories - 1]
            self.kept_.append(np.sort(values[order]))
        return self

    def transform(self, x: Floats) -> Floats:
        """Replace each value with its code."""
        x = np.asarray(x)
        codes = np.zeros(x.shape, dtype=np.float32)
        for i, kept in enumerate(self.kept_):
            position = np.minimum(np.searchsorted(kept, x[:, i]), len(kept) - 1)
            codes[:, i] = np.where(kept[position] == x[:, i], position + 1, 0)
        return codes


# From standard to very cautious: rare outcomes overfit easily.
BOOSTED_SETTINGS: dict[str, dict[str, Any]] = {
    "standard": {"max_iter": 200, "learning_rate": 0.1, "max_leaf_nodes": 31,
                 "min_samples_leaf": 200, "l2_regularization": 1.0},
    "regularized": {"max_iter": 300, "learning_rate": 0.1, "max_leaf_nodes": 31,
                    "min_samples_leaf": 2_000, "l2_regularization": 10.0},
    "small": {"max_iter": 150, "learning_rate": 0.05, "max_leaf_nodes": 15,
              "min_samples_leaf": 2_000, "l2_regularization": 10.0},
    "cautious": {"max_iter": 60, "learning_rate": 0.05, "max_leaf_nodes": 7,
                 "min_samples_leaf": 5_000, "l2_regularization": 50.0},
}  # fmt: skip


def _columns(features: Sequence[str], categorical: bool) -> list[int]:
    return [INDEX[name] for name in features if FEATURES[INDEX[name]].categorical == categorical]


def boosted_pipeline(features: Sequence[str], settings: Mapping[str, Any]) -> Pipeline:
    """Gradient boosting; missing scheduled minutes are passed through as missing."""
    check_features([FEATURES[INDEX[name]] for name in features])
    categorical = _columns(features, categorical=True)
    columns = ColumnTransformer(
        [
            ("categories", TopCategoryEncoder(), categorical),
            ("numbers", "passthrough", _columns(features, categorical=False)),
        ]
    )
    model = HistGradientBoostingClassifier(
        categorical_features=list(range(len(categorical))),
        early_stopping=False,
        random_state=config.MODEL_SEED,
        **settings,
    )
    return make_pipeline(columns, model)


def logistic_pipeline(features: Sequence[str]) -> Pipeline:
    """Logistic regression on one-hot categories and scaled distance."""
    features = [name for name in features if name not in LOGISTIC_EXCLUDES]
    check_features([FEATURES[INDEX[name]] for name in features])
    numbers = make_pipeline(SimpleImputer(strategy="median"), StandardScaler())
    columns = ColumnTransformer(
        [
            # Double precision: the fit adds up millions of rows.
            ("categories", OneHotEncoder(handle_unknown="ignore", dtype=np.float64),
             _columns(features, categorical=True)),
            ("numbers", numbers, _columns(features, categorical=False)),
        ]
    )  # fmt: skip
    return make_pipeline(columns, LogisticRegression(solver="newton-cholesky", max_iter=100))


def fit_logistic(features: Sequence[str], train: Split) -> tuple[Pipeline, list[Ints]]:
    """Fit the logistic model and express it relative to the average training flight.

    Within each one-hot feature the coefficients are shifted so that their mean, weighted by
    training flights, is zero, and the shift moves into the intercept. Probabilities do not change
    for known categories. An unseen category contributes 0, which now means "average". Also
    returns the training flights per category. Fails rather than returning an unconverged model.
    """
    pipeline = logistic_pipeline(features)
    with warnings.catch_warnings():
        warnings.simplefilter("error", ConvergenceWarning)
        warnings.simplefilter("error", LinAlgWarning)
        pipeline.fit(train.x, train.y)
    columns, model = pipeline[0], pipeline[-1]
    indexes = next(item[2] for item in columns.transformers_ if item[0] == "categories")
    counts, start = [], 0
    for index, categories in zip(
        indexes, columns.named_transformers_["categories"].categories_, strict=True
    ):
        _, n = np.unique(train.x[:, index], return_counts=True)
        part = slice(start, start + len(categories))
        shift = float(np.average(model.coef_[0, part], weights=n))
        model.coef_[0, part] -= shift
        model.intercept_ += shift
        counts.append(n)
        start = part.stop
    return pipeline, counts


def predict(model: Pipeline | DummyClassifier, x: Floats, chunk: int = 500_000) -> Floats:
    """Probabilities of the outcome, in chunks to limit memory."""
    parts = [model.predict_proba(x[i : i + chunk])[:, 1] for i in range(0, len(x), chunk)]
    return np.concatenate(parts).astype(np.float64)


# --- Scores ---
def _losses(y: Ints, p: Floats) -> tuple[Floats, Floats]:
    """Log loss and squared error of each flight."""
    safe = np.clip(p, 1e-9, 1 - 1e-9)
    return -np.where(y == 1, np.log(safe), np.log1p(-safe)), (p - y) ** 2


def scores(y: Ints, p: Floats, prior: float) -> dict[str, Any]:
    """All scores. Brier skill is relative to always predicting ``prior``, the training rate."""
    log_loss, squared = _losses(y, p)
    baseline = float(np.mean((prior - y) ** 2))
    both = 0 < y.sum() < len(y)
    return {
        "n": len(y),
        "observed_rate": round(float(y.mean()), 5),
        "mean_predicted_rate": round(float(p.mean()), 5),
        "roc_auc": round(float(roc_auc_score(y, p)), 4) if both else None,
        "pr_auc": round(float(average_precision_score(y, p)), 4) if both else None,
        "log_loss": round(float(log_loss.mean()), 5),
        "brier": round(float(squared.mean()), 5),
        "brier_skill": round(1 - float(squared.mean()) / baseline, 5) if baseline else None,
    }


class WeekSums:
    """Losses added up by week, so that whole weeks can be resampled cheaply.

    Weather affects many flights at once, so resampling single flights would give ranges that
    are far too narrow.
    """

    def __init__(self, test: Split, prior: float) -> None:
        self.y = test.y
        _, self.week = np.unique(test.week, return_inverse=True)
        weeks = int(self.week.max()) + 1
        rng = np.random.default_rng(config.MODEL_SEED)
        self.draws = rng.multinomial(
            weeks, np.full(weeks, 1 / weeks), size=config.BOOTSTRAP_RESAMPLES
        )
        self.n = self.draws @ np.bincount(self.week)
        self.baseline = self.draws @ self._by_week((prior - test.y) ** 2)

    def _by_week(self, values: Floats) -> Floats:
        return np.bincount(self.week, weights=values)

    def log_loss_and_skill(self, p: Floats) -> tuple[Floats, Floats]:
        """Log loss and Brier skill in every resample."""
        log_loss, squared = _losses(self.y, p)
        return (
            self.draws @ self._by_week(log_loss) / self.n,
            1 - self.draws @ self._by_week(squared) / self.baseline,
        )


def _range(values: Floats) -> tuple[float, float]:
    low, high = np.quantile(values, [0.025, 0.975])
    return round(float(low), 5), round(float(high), 5)


def calibration_rows(y: Ints, p: Floats, bins: int = config.CALIBRATION_BINS) -> list[list[Any]]:
    """Quantile bins of the prediction. Equal predictions always share a bin."""
    edges = np.unique(np.quantile(p, np.linspace(0, 1, bins + 1)[1:-1]))
    index = np.searchsorted(edges, p, side="left")
    rows = []
    for number, i in enumerate(np.unique(index), 1):
        inside = index == i
        part = p[inside]
        rates = (part.min(), part.max(), part.mean(), y[inside].mean())
        rows.append([number, *(round(float(rate), 5) for rate in rates), int(inside.sum())])
    return rows


def importance_rows(model: Pipeline, features: Sequence[str], test: Split) -> list[list[Any]]:
    """Shuffle related features together on a fixed sample of test flights."""
    rng = np.random.default_rng(config.MODEL_SEED)
    size = min(config.IMPORTANCE_ROWS, len(test.y))
    sample = np.sort(rng.choice(len(test.y), size=size, replace=False))
    x, y = test.x[sample], test.y[sample]
    if not 0 < y.sum() < len(y):
        return []
    p = predict(model, x)
    base_auc, base_loss = roc_auc_score(y, p), _losses(y, p)[0].mean()
    groups: dict[str, list[int]] = {}
    for name in features:
        groups.setdefault(FEATURES[INDEX[name]].shuffled_with, []).append(INDEX[name])
    rows = []
    for group, columns in groups.items():
        drops, increases = [], []
        for _ in range(config.IMPORTANCE_REPEATS):
            shuffled = x.copy()
            shuffled[:, columns] = x[np.ix_(rng.permutation(size), columns)]
            p = predict(model, shuffled)
            drops.append(base_auc - roc_auc_score(y, p))
            increases.append(_losses(y, p)[0].mean() - base_loss)
        values = (np.mean(drops), np.std(drops), np.mean(increases), np.std(increases))
        rows.append([group, *(round(float(value), 5) for value in values)])
    return sorted(rows, key=lambda row: -row[1])


def _window_of_hour() -> dict[int, str]:
    """Departure window of each hour; every window starts and ends on a full hour."""
    return {
        hour: window.name
        for window in config.DEP_WINDOWS
        for hour in range(24)
        if (window.start <= hour * 60 < window.end)
        or (window.start > window.end and not window.end <= hour * 60 < window.start)
    }


def slice_masks(
    test: Split, known_destinations: Floats
) -> list[tuple[str, str, NDArray[np.bool_]]]:
    """Named parts of the test set."""
    column = {name: test.x[:, i] for name, i in INDEX.items()}
    slices = []
    windows = _window_of_hour()
    for window in config.DEP_WINDOWS:
        hours = [hour for hour, name in windows.items() if name == window.name]
        slices.append(("dep_window", window.name, np.isin(column["departure_hour"], hours)))
    for season, months in config.SEASONS.items():
        slices.append(("season", season, np.isin(column["month"], months)))
    for month in range(1, 11):
        slices.append(("month", f"{TEST}-{month:02d}", column["month"] == month))
    for code, carrier in enumerate(CARRIERS):
        slices.append(("carrier", carrier, column["carrier"] == code))
    slices.append(("scope", "without_NK", column["carrier"] != CARRIERS.index("NK")))
    new = ~np.isin(column["dest_airport_id"], known_destinations)
    slices.append(("scope", "destination_not_in_training", new))
    return [item for item in slices if item[2].any()]


# --- Risk breakdown ---
def breakdown(
    pipeline: Pipeline, counts: Sequence[Ints]
) -> tuple[schemas.BreakdownIntercept, list[list[Any]]]:
    """The centered logistic model as plain numbers."""
    columns, model = pipeline[0], pipeline[-1]
    indexes = next(item[2] for item in columns.transformers_ if item[0] == "categories")
    encoder = columns.named_transformers_["categories"]
    scaler = columns.named_transformers_["numbers"][-1]
    rows, start = [], 0
    for index, categories, n in zip(indexes, encoder.categories_, counts, strict=True):
        name = NAMES[index]
        for offset, (category, size) in enumerate(zip(categories, n, strict=True)):
            value = CARRIERS[int(category)] if name == "carrier" else int(category)
            log_odds = round(float(model.coef_[0, start + offset]), 5)
            rows.append([name, value, int(size), bool(size < config.MIN_SAMPLE_SIZE), log_odds])
        start += len(categories)
    return (
        schemas.BreakdownIntercept(
            intercept=round(float(model.intercept_[0]), 5),
            distance_mean=round(float(scaler.mean_[0]), 3),
            distance_scale=round(float(scaler.scale_[0]), 3),
            distance_log_odds=round(float(model.coef_[0, -1]), 5),
        ),
        rows,
    )


def breakdown_probability(
    terms: schemas.BreakdownIntercept, rows: Sequence[Sequence[Any]], x: Floats
) -> Floats:
    """Recompute probabilities from the exported (rounded) numbers alone, as the site will."""
    distance = (x[:, INDEX["distance"]].astype(np.float64) - terms.distance_mean) / (
        terms.distance_scale
    )
    total = terms.intercept + terms.distance_log_odds * distance
    tables: dict[str, dict[float, float]] = {}
    for name, value, _, _, log_odds in rows:
        code = CARRIERS.index(value) if name == "carrier" else value
        tables.setdefault(name, {})[code] = log_odds
    for name, table in tables.items():
        values, inverse = np.unique(x[:, INDEX[name]], return_inverse=True)
        total += np.array([table.get(float(value), 0.0) for value in values])[inverse]
    return 1 / (1 + np.exp(-total))


# --- The full evaluation ---
@dataclass
class Tables:
    """Rows collected while going through the targets."""

    metrics: list[list[Any]]
    ablation: list[list[Any]]
    calibration: list[list[Any]]
    importances: list[list[Any]]
    slices: list[list[Any]]
    tuning: list[list[Any]]
    contributions: list[list[Any]]


def choose_settings(
    target: str, train: Split, grid: Mapping[str, Mapping[str, Any]], tables: Tables
) -> str:
    """Pick boosted-model settings by log loss on held-out weeks of the training year."""
    every, remainder = config.MODEL_VALIDATION_WEEK
    held_out = train.week % 100 % every == remainder
    fit, check = train.only(~held_out), train.only(held_out)
    results = {}
    for name, settings in grid.items():
        p = predict(boosted_pipeline(NAMES, settings).fit(fit.x, fit.y), check.x)
        results[name] = scores(check.y, p, float(fit.y.mean()))
        log.info("%s tuning %s: log loss %.5f", target, name, results[name]["log_loss"])
    best = min(results, key=lambda name: results[name]["log_loss"])
    tables.tuning += [
        [target, name, r["n"], r["log_loss"], r["roc_auc"], name == best]
        for name, r in results.items()
    ]
    return best


def _ablation_rows(
    target: str, model: str, found: Mapping[str, dict[str, Any]], skill: Mapping[str, Floats]
) -> list[list[Any]]:
    """Gains of each group over nothing, and over the other group."""
    rows = []
    for group, other in (("carrier", "schedule"), ("schedule", "carrier")):
        for added, better, base in (("alone", group, "none"), ("last", "all", other)):
            gains = [
                round(sign * (found[better][name] - found[base][name]), 5)
                for name, sign in (("roc_auc", 1), ("pr_auc", 1), ("log_loss", -1),
                                   ("brier_skill", 1))
            ]  # fmt: skip
            rows.append(
                [target, model, group, added, *gains, *_range(skill[better] - skill[base])]
            )
    return rows


def evaluate_target(
    con: Con, target: Target, grid: Mapping[str, Mapping[str, Any]], tables: Tables
) -> tuple[schemas.BreakdownIntercept, dict[str, Any]]:
    """Fit and score every model for one target."""
    train = load_split(con, target, TRAIN)
    chosen = choose_settings(target.name, train, grid, tables)
    test = load_split(con, target, TEST)
    prior = float(train.y.mean())
    weeks = WeekSums(test, prior)

    def record(model: str, features: str, window: str, n: int, p: Floats) -> dict[str, Any]:
        found = scores(test.y, p, prior)
        log_loss, skill = weeks.log_loss_and_skill(p)
        tables.metrics.append(
            [target.name, model, features, window, n, *found.values(),
             *_range(log_loss), *_range(skill)]
        )  # fmt: skip
        log.info("%s %s %s (%s): AUC %s, Brier skill %s", target.name, model, features,
                 window, found["roc_auc"], found["brier_skill"])  # fmt: skip
        return found | {"skill": skill}

    full_year, ten_months = f"{TRAIN} (12 mo)", f"{TRAIN} (Jan-Oct)"
    dummy = DummyClassifier(strategy="prior").fit(train.x[:, :1], train.y)
    p = predict(dummy, test.x[:, :1])
    none = record("dummy", "none", full_year, len(train.y), p)
    tables.calibration += [[target.name, "dummy", *row] for row in calibration_rows(test.y, p)]

    masks = slice_masks(test, np.unique(train.x[:, INDEX["dest_airport_id"]]))
    intercept: schemas.BreakdownIntercept | None = None
    details: dict[str, Any] = {"boosted_settings": {"name": chosen, **grid[chosen]}}
    for name in ("logistic", "boosted"):
        found = {"none": none}
        for feature_set, features in FEATURE_SETS.items():
            if name == "logistic":
                model, counts = fit_logistic(features, train)
            else:
                model = boosted_pipeline(features, grid[chosen]).fit(train.x, train.y)
            p = predict(model, test.x)
            found[feature_set] = record(name, feature_set, full_year, len(train.y), p)
        # The loop ends on "all": the full model gets the detailed tables.
        used = [f for f in NAMES if name == "boosted" or f not in LOGISTIC_EXCLUDES]
        if name == "logistic":
            intercept, rows = breakdown(model, counts)
            tables.contributions += [[target.name, *row] for row in rows]
            worst = float(np.abs(breakdown_probability(intercept, rows, test.x) - p).max())
            if worst > MAX_BREAKDOWN_ERROR:
                raise RuntimeError(f"the exported breakdown differs from the model by {worst:.6f}")
            log.info("%s breakdown matches the model within %.6f", target.name, worst)
            details["logistic_iterations"] = int(model[-1].n_iter_[0])
        tables.ablation += _ablation_rows(
            target.name, name, found, {key: value["skill"] for key, value in found.items()}
        )
        tables.calibration += [[target.name, name, *row] for row in calibration_rows(test.y, p)]
        tables.importances += [
            [target.name, name, *row] for row in importance_rows(model, used, test)
        ]
        for kind, label, mask in masks:
            part = scores(test.y[mask], p[mask], prior)
            tables.slices.append(
                [target.name, name, kind, label, part["n"] < config.MIN_SAMPLE_SIZE,
                 *part.values()]
            )  # fmt: skip

    part = train.only(train.x[:, INDEX["month"]] <= 10)
    del train
    record("logistic", "all", ten_months, len(part.y),
           predict(fit_logistic(NAMES, part)[0], test.x))  # fmt: skip
    boosted = boosted_pipeline(NAMES, grid[chosen]).fit(part.x, part.y)
    record("boosted", "all", ten_months, len(part.y), predict(boosted, test.x))
    assert intercept is not None
    return intercept, details


CAVEATS = (
    "These are booking-time models. They know nothing about live weather, the inbound aircraft or "
    "air traffic on the day, which drive many delays, so accuracy has a natural ceiling.",
    f"There is one training year, so an effect such as July partly means July {TRAIN}'s weather.",
    f"The test set is January-October {TEST}. November and December are missing from it.",
    "BTS lists the final schedule, which can differ from the schedule at booking.",
    "Routes and hubs often imply an airline, so carrier and schedule effects cannot be separated "
    "cleanly. The ablation gives each group's gain alone and added last, as a range.",
    f"Spirit (NK) has no flights after {TEST}-05-01, so its results cover January to 1 May only. "
    "The slice 'without_NK' leaves it out.",
    f"Hawaiian is reported as Alaska from {TEST}-01-01, so both are combined as AS+HA.",
    "Associations only: a high value for an airline or airport does not prove it causes delays.",
    "From January 2027, Section 511(b) changes how CarrierDelay is classified. Neither target uses "
    "delay causes, so these models are not affected.",
)


def _metadata(con: Con, details: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "source": "U.S. DOT BTS Marketing Carrier On-Time Performance",
        "scope": f"Departures from the Top {config.TOP_AIRPORTS_LIMIT} U.S. airports.",
        "targets": {target.name: target.definition for target in TARGETS},
        "split": {
            "train": f"{TRAIN}-01 to {TRAIN}-12",
            "test": f"{TEST}-01 to {TEST}-10",
            "months_missing_from_test": ["November", "December"],
            "rows": {str(year): count_rows(con, year) for year in (TRAIN, TEST)},
            "implausible_schedule": (
                "Scheduled minutes that fail the plausibility rules, judged against "
                f"{TRAIN} route medians. The flights stay in; the boosted model treats the value "
                "as missing and the logistic model does not use it."
            ),
        },
        "features": {
            name: {"features": list(features), "logistic_excludes": list(LOGISTIC_EXCLUDES)}
            for name, features in FEATURE_SETS.items()
        },
        "models": {
            "dummy": f"Always predicts the {TRAIN} rate.",
            "logistic": "Logistic regression on one-hot categories and scaled distance.",
            "boosted": (
                "Histogram gradient boosting. Each feature has at most "
                f"{config.MODEL_MAX_CATEGORIES} categories; the rarest {TRAIN} destinations and "
                "any destination first seen later share one 'other' category."
            ),
            "tuning": (
                f"Settings were chosen by log loss on every fifth week of {TRAIN}, then refitted "
                f"on all of {TRAIN}. {TEST} was not used to choose anything."
            ),
            "fitted": details,
        },
        "scores": {
            "brier_skill": (
                f"1 minus Brier score / Brier score of always predicting the {TRAIN} rate. 0 means "
                "no better than that; negative means worse."
            ),
            "ranges": (
                f"95% ranges from {config.BOOTSTRAP_RESAMPLES} resamples of whole test weeks. They "
                "cover the choice of test weeks, not the use of a single training year."
            ),
            "pr_auc": "Compare with observed_rate, which is what random guessing would score.",
        },
        "calibration": (
            f"{config.CALIBRATION_BINS} quantile bins of the prediction. Equal predictions always "
            "share a bin, so bins can differ in size and the dummy has a single bin."
        ),
        "importances": (
            f"Full models, {config.IMPORTANCE_REPEATS} shuffles on a fixed sample of up to "
            f"{config.IMPORTANCE_ROWS} test flights. Distance and scheduled minutes are shuffled "
            "together. Related features can share or hide each other's importance."
        ),
        "slices": "Full models. brier_skill compares with the overall training rate.",
        "carrier_names": {c: config.CARRIER_NAMES[c] for c in CARRIERS},
        "caveats": CAVEATS,
        "versions": {"scikit-learn": sklearn.__version__, "numpy": np.__version__},
        "seed": config.MODEL_SEED,
    }


def build_model_eval(
    con: Con, grid: Mapping[str, Mapping[str, Any]] = BOOSTED_SETTINGS
) -> schemas.ModelEvalFile:
    """Train, test and describe every model."""
    prepare(con)
    tables = Tables([], [], [], [], [], [], [])
    intercepts, details = {}, {}
    for target in TARGETS:
        intercepts[target.name], details[target.name] = evaluate_target(con, target, grid, tables)

    def table(model: Callable[..., Any], rows: list[list[Any]]) -> Any:  # noqa: ANN401
        return model(columns=list(model.expected), rows=rows)

    return schemas.ModelEvalFile(
        metadata=_metadata(con, details),
        metrics=table(schemas.ModelMetrics, tables.metrics),
        ablation=table(schemas.ModelAblation, tables.ablation),
        calibration=table(schemas.ModelCalibration, tables.calibration),
        importances=table(schemas.ModelImportances, tables.importances),
        slices=table(schemas.ModelSlices, tables.slices),
        tuning=table(schemas.ModelTuning, tables.tuning),
        risk_breakdown=schemas.RiskBreakdown(
            metadata={
                "model": "The logistic model ('logistic', 'all'), not the boosted model.",
                "formula": (
                    "log_odds = intercept + the log_odds of each category + distance_log_odds * "
                    "(distance - distance_mean) / distance_scale; "
                    "probability = 1 / (1 + exp(-log_odds))."
                ),
                "reference": (
                    f"Within each feature the values average 0 over {TRAIN} flights, so a value "
                    "reads as 'compared with the average flight'."
                ),
                "unseen": (
                    "A category that is not listed, such as a new destination, contributes 0.0: "
                    "it is treated as average. The evaluated model does the same."
                ),
                "scope": f"Departures from the Top {config.TOP_AIRPORTS_LIMIT} airports only.",
                "caution": "Baseline risk from past patterns; associations, not causes.",
            },
            targets=intercepts,
            contributions=table(schemas.BreakdownContributions, tables.contributions),
        ),
    )
