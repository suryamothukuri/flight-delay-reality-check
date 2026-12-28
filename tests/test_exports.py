"""Export aggregations on small synthetic databases."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Sequence
from datetime import date
from pathlib import Path

import build_exports
import duckdb
import pytest
from conftest import LoadRows, cancelled, diverted, flight
from pydantic import ValidationError

from flight_check import config, exports
from flight_check import export_schemas as schemas

Con = duckdb.DuckDBPyConnection
Row = dict[str, str]


def set_cells(con: Con, rows: Sequence[tuple[int, str, str, int, int]]) -> None:
    """Install matching cells given as (dest, year-month, carrier, flights, late flights)."""
    con.execute(
        """CREATE OR REPLACE TEMP TABLE cells (origin_id INTEGER, dest_id INTEGER,
        year_month VARCHAR, dep_window VARCHAR, yoy_year BIGINT, carrier VARCHAR, n BIGINT,
        late_n BIGINT)"""
    )
    for dest, month, carrier, n, late in rows:
        year = int(month[:4]) if month[5:] <= "10" else None
        con.execute(
            "INSERT INTO cells VALUES (1, ?, ?, 'midday', ?, ?, ?, ?)",
            [dest, month, year, carrier, n, late],
        )


# --- Rates, causes, diversions ---
def test_causes_missing_is_counted_but_left_out_of_shares(load_rows: LoadRows) -> None:
    con = load_rows(
        [
            flight(delay=100, causes=(25, 0, 0, 0, 75)),
            flight(delay=332, causes=(0, 0, 0, 0, 0)),
            flight(),
        ]
    )
    [row] = exports.build_routes(con)["ATL"].carriers.records()
    assert (row["delayed_15_n"], row["causes_missing_n"], row["cause_minutes"]) == (2, 1, 100)
    assert (row["carrier_share"], row["late_aircraft_share"]) == (0.25, 0.75)
    assert sum(row[name] for name in schemas.CAUSE_SHARES) == pytest.approx(1)


def test_shares_are_null_when_no_late_flight_has_causes(load_rows: LoadRows) -> None:
    con = load_rows([flight(delay=332, causes=(0, 0, 0, 0, 0))])
    [row] = exports.build_routes(con)["ATL"].carriers.records()
    assert [row[name] for name in schemas.CAUSE_SHARES] == [None] * 5
    assert row["cause_minutes"] == 0


def test_cancelled_and_diverted_flights_use_their_own_denominators(load_rows: LoadRows) -> None:
    con = load_rows([flight(), flight(delay=200), cancelled(), diverted(240), diverted()])
    [row] = exports.build_routes(con)["ATL"].carriers.records()
    assert (row["n"], row["completed_n"], row["cancelled_n"]) == (5, 2, 1)
    assert (row["diverted_n"], row["diverted_3hr_n"], row["diverted_unreached_n"]) == (2, 1, 1)
    assert row["delay_15_rate"] == 0.5
    assert row["severe_3hr_cancel_rate"] == round(2 / 3, 4)  # diverted flights left out
    assert row["cancel_rate"] == 0.2
    assert row["arr_delay_p50"] == 100
    assert row["low_sample"] is True


def test_renamed_airport_is_one_destination(load_rows: LoadRows) -> None:
    con = load_rows([flight(route="ATL-PBI"), flight(day="2026-08-02", route="ATL-DJT")])
    [row] = exports.build_routes(con)["ATL"].destinations.records()
    assert (row["dest_id"], row["iata"], row["aliases"], row["n"]) == (14027, "DJT", "PBI", 2)


def test_operating_carriers_split_a_brand(load_rows: LoadRows) -> None:
    con = load_rows([flight(), flight(Operating_Airline="9E"), flight(Operating_Airline="9E")])
    route = exports.build_routes(con)["ATL"]
    rows = [(r["carrier"], r["operating_carrier"], r["n"])
            for r in route.operating_carriers.records()]  # fmt: skip
    assert rows == [("DL", "9E", 2), ("DL", "DL", 1)]
    assert "combined" in route.metadata["aggregation"]["heatmap"]


# --- National comparisons ---
def test_alaska_and_hawaiian_are_combined_except_in_monthly(load_rows: LoadRows) -> None:
    con = load_rows(
        [
            flight(carrier="HA", delay=20),
            flight(carrier="AS"),
            flight(day="2026-01-15", carrier="AS", delay=20),
        ]
    )
    view = exports.build_national(con).marketing
    [yoy] = view.yoy.records()
    assert (yoy["carrier"], yoy["n_2025"], yoy["n_2026"]) == ("AS+HA", 2, 1)
    assert (yoy["delay_15_rate_2025"], yoy["delay_15_rate_2026"]) == (0.5, 1.0)
    raw = [(r["year_month"], r["carrier"]) for r in view.monthly.records()]
    assert raw == [("2025-01", "AS"), ("2025-01", "HA"), ("2026-01", "AS")]
    assert [r["n"] for r in view.monthly_combined.records()] == [2, 1]
    # Alone on the route once combined: neither is a competitor of the other.
    assert view.head_to_head.rows == []
    [matched] = view.matched.records()
    assert (matched["n_shared_cells"], matched["matched_gap"]) == (0, None)


def test_year_over_year_uses_january_to_october_only(load_rows: LoadRows) -> None:
    rows = [flight(day=f"{year}-{month:02d}-10") for year in (2025, 2026) for month in range(1, 11)]
    rows += [flight(day="2025-11-10", delay=90), flight(day="2025-12-24", delay=90)]
    rows += [flight(day=f"2025-{month:02d}-10", carrier="NK") for month in range(1, 11)]
    rows += [flight(day="2026-05-01", carrier="NK")]
    yoy = {r["carrier"]: r for r in exports.build_national(load_rows(rows)).marketing.yoy.records()}
    assert (yoy["DL"]["status"], yoy["DL"]["n_2025"], yoy["DL"]["n_2026"]) == ("complete", 10, 10)
    assert (yoy["DL"]["delay_15_rate_2025"], yoy["DL"]["delay_15_change"]) == (0, 0)
    assert (yoy["NK"]["status"], yoy["NK"]["months_2026"]) == ("partial", 1)
    assert yoy["NK"]["delay_15_change"] is None


def test_matched_gap_by_hand(con: Con) -> None:
    set_cells(
        con,
        [
            (1, "2025-01", "AA", 100, 30), (1, "2025-01", "BB", 50, 10),
            (1, "2025-01", "CC", 50, 20), (2, "2026-01", "AA", 300, 30),
            (2, "2026-01", "BB", 100, 20), (3, "2025-01", "AA", 100, 100),
        ],
    )  # fmt: skip
    row = {r["carrier"]: r for r in exports.matched_table(con).records()}["AA"]
    # Route 3 has no competitor. Others: 30/100 late on route 1 and 20/100 on route 2.
    assert (row["completed_n"], row["shared_completed_n"], row["n_shared_cells"]) == (500, 400, 2)
    assert row["coverage_pct"] == 80
    assert row["self_competed_rate"] == 0.15
    assert row["competitors_competed_rate"] == round((100 * 0.3 + 300 * 0.2) / 400, 4)
    assert row["matched_gap"] == -0.075
    assert (row["matched_gap_jan_oct_2025"], row["matched_gap_jan_oct_2026"]) == (0, -0.1)


def test_inter_island_flights_are_shown_separately(load_rows: LoadRows) -> None:
    rows = [
        flight(route="HNL-OGG", carrier="HA", delay=20), flight(route="HNL-OGG", carrier="WN"),
        flight(route="ATL-HNL", carrier="AS"), flight(route="ATL-HNL", carrier="DL", delay=20),
    ]  # fmt: skip
    national = exports.build_national(load_rows(rows))
    table = {r["carrier"]: r["matched_gap"] for r in national.marketing.matched.records()}
    note = {r["carrier"]: r for r in national.metadata["matched"]["inter_island"]["carriers"]}
    assert set(note) == {"AS+HA"}  # Southwest has no other flights here
    assert note["AS+HA"]["matched_gap"] == table["AS+HA"] == 0
    assert note["AS+HA"]["matched_gap_excluding_inter_island"] == -1
    assert note["AS+HA"]["shared_completed_n_excluding_inter_island"] == 1


def test_low_coverage_is_not_ranked(con: Con) -> None:
    set_cells(
        con,
        [(1, "2025-01", "AA", 10, 1), (1, "2025-01", "BB", 10, 2), (2, "2025-01", "BB", 90, 9)],
    )
    rows = {r["carrier"]: r for r in exports.matched_table(con).records()}
    assert (rows["AA"]["rank_matched"], rows["AA"]["low_coverage"]) == (1, False)
    assert (rows["BB"]["rank_matched"], rows["BB"]["low_coverage"]) == (None, True)


def test_head_to_head_weights_by_flights_not_cells(con: Con) -> None:
    set_cells(
        con,
        [
            (1, "2025-01", "AA", 300, 30), (1, "2025-01", "BB", 300, 60),
            # One AA flight, late, against many: weight 1 on both sides.
            (2, "2025-01", "AA", 1, 1), (2, "2025-01", "BB", 300, 0),
        ],
    )  # fmt: skip
    [row] = exports.head_to_head_table(con).records()
    assert row["matched_weight_n"] == 301
    assert row["rate_a"] == round((300 * 0.1 + 1) / 301, 4)
    assert row["rate_b"] == round(300 * 0.2 / 301, 4)
    assert row["gap"] < -0.09  # an unweighted mean of cells would give +0.45
    assert (row["routes_shared"], row["routes_won_a"], row["routes_won_b"]) == (2, 1, 1)
    assert row["routes_won_a_pct"] == 50


def reversal_cells(late_b_2026: int) -> list[tuple[int, str, str, int, int]]:
    """AA is better overall but worse on three shared routes."""
    cells = []
    for month, late_b in (("2025-01", 300), ("2026-01", late_b_2026)):
        for dest in (1, 2, 3):
            cells += [(dest, month, "AA", 1000, 400), (dest, month, "BB", 1000, late_b)]
        cells += [(4, month, "AA", 9000, 0), (5, month, "BB", 9000, 2700)]
    return cells


@pytest.mark.parametrize(("late_b_2026", "stable"), [(300, True), (399, False), (500, False)])
def test_reversal_must_hold_clearly_in_both_years(
    con: Con, late_b_2026: int, stable: bool
) -> None:
    set_cells(con, reversal_cells(late_b_2026))
    [row] = exports.head_to_head_table(con).records()
    assert row["national_gap"] < 0
    assert row["stable_reversal"] is stable


def test_windows_never_mix_periods(con: Con) -> None:
    set_cells(
        con,
        [
            (1, "2025-01", "AA", 100, 10), (1, "2025-01", "BB", 100, 20),
            (1, "2025-12", "AA", 100, 50), (1, "2025-12", "BB", 100, 0),
            (1, "2026-01", "AA", 100, 30), (1, "2026-01", "BB", 100, 10),
        ],
    )  # fmt: skip
    rows = {row["window"]: row for row in exports.head_to_head_windows(con).records()}
    assert {name: (row["gap"], row["matched_weight_n"]) for name, row in rows.items()} == {
        "All months": (0.2, 300),
        "2025 (12 mo)": (0.2, 200),
        "2025 (Jan-Oct)": (-0.1, 100),
        "2026 (Jan-Oct)": (0.2, 100),
    }


@pytest.mark.parametrize(("late_b_2026", "stable"), [(300, True), (399, False), (500, False)])
def test_airport_reversal_checks_both_years(con: Con, late_b_2026: int, stable: bool) -> None:
    set_cells(con, reversal_cells(late_b_2026))
    con.execute("CREATE TEMP TABLE top_airports AS SELECT 1 volume_rank, 1 airport_id, 'ATL' iata")
    rows = exports.airport_head_to_head(con).records()
    assert [row["window"] for row in rows] == list(exports.PAIR_WINDOWS)
    assert {row["stable_reversal"] for row in rows} == {stable}
    assert {(row["airport_id"], row["iata"], row["routes_shared"]) for row in rows} == {
        (1, "ATL", 3)
    }


def test_small_airport_pairs_are_left_out(con: Con) -> None:
    set_cells(con, [(d, "2025-01", c, 100, 10) for d in (1, 2, 3) for c in ("AA", "BB")])
    con.execute("CREATE TEMP TABLE top_airports AS SELECT 1 volume_rank, 1 airport_id, 'ATL' iata")
    assert exports.airport_head_to_head(con).rows == []


# --- Aircraft chains ---
def leg(
    route: str, crs: str, dep_delay: int, arr: str, delay: int, day: str = "2025-05-14",
    tail: str = "N1TEST", inherited: int = 0, **fields: str,
) -> Row:  # fmt: skip
    """One leg; actual departure and scheduled arrival follow from the other clock and delay.

    ``inherited`` minutes go to the late inbound aircraft and the rest to the carrier.
    """

    def shift(hhmm: str, minutes: int) -> str:
        total = (int(hhmm[:2]) * 60 + int(hhmm[2:]) + minutes) % 1440
        return f"{total // 60:02d}{total % 60:02d}" if total else "2400"

    late = (delay - inherited, 0, 0, 0, inherited)
    return flight(day=day, route=route, delay=delay, causes=late, **fields) | {
        "Tail_Number": tail, "CRSDepTime": crs, "DepTime": shift(crs, dep_delay),
        "DepDelay": f"{dep_delay}.00", "ArrTime": arr, "CRSArrTime": shift(arr, -delay),
    }  # fmt: skip


def day_flags(con: Con) -> dict[str, object]:
    exports.create_aircraft_days(con)
    result = con.execute("SELECT * FROM aircraft_days")
    names = [item[0] for item in result.description]
    [row] = result.fetchall()
    return dict(zip(names, row, strict=True))


def snowball(inherited: Sequence[int] = (0, 20, 50, 80), **kwargs: str) -> list[Row]:
    return [
        leg("ATL-ORD", "0700", 20, "0820", 20, inherited=inherited[0], **kwargs),
        leg("ORD-ATL", "0830", 50, "1220", 50, inherited=inherited[1], **kwargs),
        leg("ATL-ORD", "1230", 80, "1450", 80, inherited=inherited[2], **kwargs),
        leg("ORD-SJU", "1500", 120, "2330", 120, inherited=inherited[3], **kwargs),
    ]


def recovery(inherited: Sequence[int] = (0, 30, 0, 0)) -> list[Row]:
    return [
        leg("ATL-ORD", "0700", 60, "0900", 60, inherited=inherited[0]),
        leg("ORD-ATL", "0930", 30, "1300", 30, inherited=inherited[1]),
        leg("ATL-ORD", "1400", 10, "1510", 10),
        leg("ORD-ATL", "1600", 0, "1850", -5),
    ]


def ground_minutes(con: Con, column: str = "ground_minutes") -> list[int | None]:
    exports.create_aircraft_days(con)
    rows = con.execute(f"SELECT {column} FROM legs ORDER BY leg").fetchall()
    return [row[0] for row in rows]


@pytest.mark.parametrize(
    ("first", "second", "expected"),
    [
        # Arrives at 2400, leaves at 00:30 after a delay past midnight.
        (("ATL-ORD", "2200", 0, "2400", 0), ("ORD-ATL", "2330", 60, "0330", 60), 30),
        # Red-eye: departs 23:00, lands 05:00 the next day.
        (("SJU-ATL", "2300", 0, "0500", 0), ("ATL-ORD", "2350", 370, "0700", 370), 60),
        # Scheduled 23:50, leaves 00:20 the next day and lands 01:30 that same day.
        (("ATL-ORD", "2350", 30, "0130", 30), ("ORD-ATL", "2355", 125, "0500", 125), 30),
        # Delayed to exactly midnight, reported as 2400.
        (("ATL-ORD", "2330", 30, "0100", 30), ("ORD-ATL", "2355", 95, "0430", 95), 30),
        # Westbound into an earlier time zone: lands "before" it left.
        (("ATL-ORD", "1000", 0, "0955", 0), ("ORD-ATL", "1030", 0, "1330", 0), 35),
    ],
)
def test_ground_time_across_midnight_and_time_zones(
    load_rows: LoadRows, first: tuple, second: tuple, expected: int
) -> None:
    con = load_rows([leg(*first), leg(*second)])
    assert ground_minutes(con) == [None, expected]
    flags = day_flags(con)
    assert (flags["broken"], flags["negative_ground"], flags["clock_mismatch"]) == (False,) * 3


@pytest.mark.parametrize(
    ("first", "second", "expected"),
    [
        # Scheduled to land at 2400 and leave at 00:45 on the next day's clock.
        (("ATL-ORD", "2200", 0, "2400", 0), ("ORD-ATL", "2350", 55, "0345", 55), -10),
        # Red-eye: scheduled 23:00 to 05:00 the next day, so 23:50 the same evening is no turn.
        (("SJU-ATL", "2300", 0, "0500", 0), ("ATL-ORD", "2350", 370, "0700", 370), -310),
        # Scheduled to leave at 2400, which is midnight at the end of the flight date.
        (("ATL-ORD", "2130", 0, "2320", 0), ("ORD-ATL", "2400", 5, "0305", 5), 40),
        # Late arrival past midnight does not move the scheduled arrival of 23:20.
        (("ATL-ORD", "2130", 60, "0020", 60), ("ORD-ATL", "2355", 65, "0405", 65), 35),
        # Westbound into an earlier time zone: scheduled to land "before" it left.
        (("ATL-ORD", "1000", 0, "0955", 0), ("ORD-ATL", "1030", 0, "1330", 0), 35),
    ],
)
def test_scheduled_turn_across_midnight_and_time_zones(
    load_rows: LoadRows, first: tuple, second: tuple, expected: int
) -> None:
    con = load_rows([leg(*first), leg(*second)])
    assert ground_minutes(con, "sched_ground_minutes") == [None, expected]


def test_broken_and_impossible_days_are_marked(load_rows: LoadRows) -> None:
    con = load_rows([leg("ATL-ORD", "0700", 0, "0800", 0), leg("SJU-ATL", "0900", 0, "1200", 0)])
    assert day_flags(con)["broken"] is True


def test_departure_before_arrival_is_marked(load_rows: LoadRows) -> None:
    con = load_rows([leg("ATL-ORD", "0700", 0, "0900", 0), leg("ORD-ATL", "0830", 0, "1130", 0)])
    assert day_flags(con)["negative_ground"] is True


def test_wrong_departure_clock_is_marked(load_rows: LoadRows) -> None:
    bad = leg("ATL-ORD", "0700", 0, "0900", 0) | {"DepTime": "0745"}
    assert day_flags(load_rows([bad]))["clock_mismatch"] is True


def test_snowball_day_is_published_without_its_tail_number(load_rows: LoadRows) -> None:
    con = load_rows(snowball())
    domino = exports.build_domino(con)
    [chain] = domino.chains
    assert (chain.id, chain.kind, chain.weekday) == ("CHAIN-01", "snowball", "Wednesday")
    assert [item.arr_delay for item in chain.legs] == [20, 50, 80, 120]
    assert [item.ground_minutes_before for item in chain.legs] == [None, 60, 90, 130]
    assert [item.sched_ground_minutes_before for item in chain.legs] == [None, 30, 60, 90]
    assert (chain.legs[1].crs_dep, chain.legs[1].actual_dep) == ("08:30", "09:20")
    assert (chain.legs[1].crs_arr, chain.legs[1].actual_arr) == ("11:30", "12:20")
    assert "aircraft swaps" in domino.metadata["chain_rules"]["scheduled_ground_time"]
    text = domino.model_dump_json()
    assert "N1TEST" not in text
    assert "2025-05-14" not in text


def test_recovery_day(load_rows: LoadRows) -> None:
    con = load_rows(recovery())
    assert [chain.kind for chain in exports.build_domino(con).chains] == ["recovery"]


def swapped_snowball(crs_dep: str, dep_delay: int) -> list[Row]:
    """Leg 2 lands at 12:20, scheduled 11:30; leg 3 leaves as given and lands 80 minutes late."""
    first, second, _, last = snowball()
    return [first, second, leg("ATL-ORD", crs_dep, dep_delay, "1450", 80, inherited=50), last]


def swapped_recovery(crs_dep: str, dep_delay: int) -> list[Row]:
    """Leg 1 lands at 09:00, scheduled 08:00; leg 2 leaves as given and lands 30 late."""
    first, _, *rest = recovery()
    return [first, leg("ORD-ATL", crs_dep, dep_delay, "1300", 30, inherited=30), *rest]


@pytest.mark.parametrize(
    ("rows", "kinds"),
    [
        (snowball(), ["snowball"]),  # each leg inherits exactly the delay the plane arrived with
        (snowball(inherited=(0, 21, 50, 80)), []),
        (snowball(inherited=(1, 20, 50, 80)), []),
        (recovery(), ["recovery"]),
        (recovery(inherited=(60, 30, 0, 0)), []),
    ],
    ids=["equal", "one-minute-over", "first-leg", "recovery", "recovery-first-leg"],
)
def test_inherited_delay_must_come_from_the_same_plane(
    load_rows: LoadRows, rows: list[Row], kinds: list[str]
) -> None:
    domino = exports.build_domino(load_rows(rows))
    assert [chain.kind for chain in domino.chains] == kinds
    dropped = domino.metadata["chain_counts"]["dropped_excess_late_aircraft"]
    assert dropped == (0 if kinds else 1)
    assert "another plane" in domino.metadata["chain_rules"]["late_aircraft"]


@pytest.mark.parametrize(
    ("arrived", "inherited", "excess"),
    [
        (32, 75, True),  # found in the real data: 32 minutes late, 75 blamed on the aircraft
        (32, 32, False),
        (0, 20, True),  # on time
        (-10, 20, True),  # early
        (-10, 0, False),
        (32, None, False),  # no causes reported counts as 0
    ],
)
def test_late_aircraft_minutes_against_the_previous_arrival(
    load_rows: LoadRows, arrived: int, inherited: int | None, excess: bool
) -> None:
    first = leg("ATL-ORD", "0700", 0, "0900", arrived)
    if inherited is None:
        second = leg("ORD-ATL", "1100", 5, "1400", 5)
    else:
        second = leg("ORD-ATL", "1100", 80, "1500", 80, inherited=inherited)
    assert day_flags(load_rows([first, second]))["excess_late_aircraft"] is excess


@pytest.mark.parametrize(
    ("rows", "turn", "sched_turn", "kinds"),
    [
        (swapped_snowball("1055", 133), 48, -35, []),  # the swap found in the real data
        (swapped_snowball("1149", 79), 48, 19, []),
        (swapped_snowball("1150", 78), 48, 20, ["snowball"]),
        (swapped_recovery("0725", 143), 48, -35, []),
        (swapped_recovery("0820", 88), 48, 20, ["recovery"]),
    ],
    ids=["snowball-swap", "19-minutes", "20-minutes", "recovery-swap", "recovery-20-minutes"],
)
def test_day_with_a_swapped_aircraft_is_never_chosen(
    load_rows: LoadRows, rows: list[Row], turn: int, sched_turn: int, kinds: list[str]
) -> None:
    con = load_rows(rows)
    domino = exports.build_domino(con)
    assert [chain.kind for chain in domino.chains] == kinds
    assert turn in ground_minutes(con)
    assert sched_turn in ground_minutes(con, "sched_ground_minutes")
    dropped = domino.metadata["chain_counts"]["dropped_short_scheduled_turn"]
    assert dropped == (0 if kinds else 1)


@pytest.mark.parametrize(
    "rows",
    [
        [*snowball()[:3], leg("ORD-GUM", "1500", 120, "2330", 120)],
        [*snowball()[:3], leg("ORD-SJU", "1500", 200, "2330", 200)],  # an unrelated jump
        [*snowball(), cancelled(route="SJU-ATL", day="2025-05-14", Tail_Number="N1TEST")],
        snowball(day="2025-11-02"),
        snowball(day="2026-03-08"),
        snowball(day="2026-02-10", carrier="AS"),
    ],
    ids=["date-line", "jump", "cancelled-leg", "dst-fall", "dst-spring", "as-exclusion"],
)
def test_unsafe_days_are_never_chosen(load_rows: LoadRows, rows: list[Row]) -> None:
    assert exports.build_domino(load_rows(rows)).chains == []


def test_chain_exclusion_has_exact_edges(load_rows: LoadRows) -> None:
    days = ("2025-12-31", "2026-01-01", "2026-04-21", "2026-04-22")
    con = load_rows([flight(day=day, carrier="AS") for day in days])
    exports.create_aircraft_days(con)
    kept = con.execute("SELECT flight_date FROM legs ORDER BY 1").fetchall()
    assert kept == [(date(2025, 12, 31),), (date(2026, 4, 22),)]


# --- Padding ---
def schedule(day: str, sched: int, actual: int = 200, **kwargs: str) -> Row:
    return flight(
        day=day,
        CRSElapsedTime=f"{sched}.00",
        ActualElapsedTime=f"{actual}.00",
        **kwargs,
    )


@pytest.mark.parametrize(("flights", "median"), [(29, None), (30, 210.0)])
def test_route_median_needs_30_usable_flights(
    load_rows: LoadRows, flights: int, median: float | None
) -> None:
    unusable = [schedule("2025-01-15", -74), schedule("2025-01-15", 801)]
    con = load_rows([schedule("2025-01-15", 210)] * flights + unusable)
    exports.create_schedule_rows(con)
    rows = con.execute("SELECT usable_n, route_median FROM route_medians").fetchall()
    assert rows == [(flights, median)]


def test_only_usable_completed_flights_are_compared(load_rows: LoadRows) -> None:
    con = load_rows(
        [schedule("2025-01-15", 210)] * 30
        + [
            schedule("2025-01-15", 700),  # over 3x the route median
            schedule("2025-01-15", 0),
            schedule("2025-12-15", 210),  # outside January-October
            cancelled(),
            diverted(30),
        ]
    )
    exports.create_schedule_rows(con)
    assert con.execute("SELECT COUNT(*), MAX(sched) FROM schedule_rows").fetchall() == [(30, 210)]


def test_carrier_mix_is_separated_from_schedule_change(
    load_rows: LoadRows, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Neither airline changes its schedule, but the slower one flies more in 2026."""
    monkeypatch.setattr(config, "PADDING_MIN_FLIGHTS", 100)
    rows = []
    for day, fast, slow in (("2025-01-15", 80, 40), ("2026-01-15", 40, 80)):
        rows += [schedule(day, 200, carrier="DL")] * fast
        rows += [schedule(day, 230, carrier="AS" if "2026" in day else "HA")] * slow
    padding = exports.build_padding(load_rows(rows))
    [route] = padding.routes.records()
    assert route["sched_change"] == 10
    assert (route["same_operator_n"], route["same_operator_sched_change"]) == (80, 0)
    breakdown = [(r["carrier"], r["sched_change"]) for r in padding.top_route_carriers.records()]
    assert sorted(breakdown) == [("AS+HA", 0), ("DL", 0)]


# --- Schemas, checks and files ---
def test_table_rejects_bad_content() -> None:
    columns = list(schemas.HourlyCurve.expected)
    good = [5, 10, 10, True, 0.1, 0.2, 1.5]
    schemas.HourlyCurve(columns=columns, rows=[good])
    for bad in (
        good[:-1],
        [5, -1, *good[2:]],
        [5, 10, 10, True, 1.2, 0.2, 1.5],
        [5, 10, 10, True, 0.1, 0.2, float("nan")],
    ):
        with pytest.raises(ValidationError):
            schemas.HourlyCurve(columns=columns, rows=[bad])
    with pytest.raises(ValidationError):
        schemas.HourlyCurve(columns=columns[:-1], rows=[])


def test_oversized_file_is_refused(
    load_rows: LoadRows, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    files = exports.build_all(load_rows([flight()], prepare=False))
    monkeypatch.setattr(config, "MAX_EXPORT_FILE_BYTES", 100)
    with pytest.raises(exports.ExportError):
        exports.write_all(files, tmp_path / "out")
    assert not (tmp_path / "out").exists()


@pytest.fixture
def small_db(load_rows: LoadRows, tmp_path: Path) -> Path:
    rows = [flight(), flight(delay=40), cancelled(), diverted(200), flight(route="SJU-PBI")]
    rows += [*snowball(), flight(day="2026-08-03", route="DJT-ATL")]
    load_rows(rows, prepare=False).close()
    return tmp_path / "test.duckdb"


def test_cli_writes_valid_files_and_leaves_the_database_alone(
    small_db: Path, tmp_path: Path
) -> None:
    before = hashlib.sha256(small_db.read_bytes()).hexdigest()
    out = tmp_path / "out"
    assert build_exports.main(["--db", str(small_db), "--out", str(out)]) == 0
    assert hashlib.sha256(small_db.read_bytes()).hexdigest() == before
    names = {str(path.relative_to(out)) for path in out.rglob("*") if path.is_file()}
    assert names == {
        "airports.json", "national_rankings.json", "domino_chains.json", "padding_trends.json",
        "routes/ATL.json", "routes/SJU.json", "routes/ORD.json", "routes/DJT.json",
    }  # fmt: skip
    airports = json.loads((out / "airports.json").read_text())
    schemas.AirportsFile.model_validate(airports)
    schemas.RouteFile.model_validate(json.loads((out / "routes/ATL.json").read_text()))
    assert {a["iata"]: a["aliases"] for a in airports["airports"]}["DJT"] == ["PBI"]


def test_rebuild_leaves_no_stale_files(small_db: Path, tmp_path: Path) -> None:
    out = tmp_path / "site" / "out"
    args = ["--db", str(small_db), "--out", str(out)]
    assert build_exports.main(args) == 0
    first = {p.relative_to(out) for p in out.rglob("*")}
    (out / "routes" / "ZZZ.json").write_text("{}")
    (out / "airports.json").write_text("old")
    assert build_exports.main(args) == 0
    assert {p.relative_to(out) for p in out.rglob("*")} == first
    assert (out / "airports.json").read_text() != "old"
    assert [p.name for p in out.parent.iterdir()] == ["out"]  # no staging folder left


def test_rebuild_keeps_the_model_file(small_db: Path, tmp_path: Path) -> None:
    out = tmp_path / "site" / "out"
    args = ["--db", str(small_db), "--out", str(out)]
    assert build_exports.main(args) == 0
    (out / config.MODEL_EVAL_NAME).write_text('{"kept": 1}')
    assert build_exports.main(args) == 0
    assert (out / config.MODEL_EVAL_NAME).read_text() == '{"kept": 1}'


def test_folder_with_other_files_is_never_replaced(small_db: Path, tmp_path: Path) -> None:
    out = tmp_path / "out"
    out.mkdir()
    (out / "notes.txt").write_text("keep me")
    assert build_exports.main(["--db", str(small_db), "--out", str(out)]) == 1
    assert [p.name for p in out.iterdir()] == ["notes.txt"]
    assert (out / "notes.txt").read_text() == "keep me"


def test_failed_swap_restores_the_old_folder(
    load_rows: LoadRows, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    files = exports.build_all(load_rows([flight()], prepare=False))
    out = tmp_path / "out"
    exports.write_all(files, out)
    (out / "airports.json").write_text("old")
    rename = Path.rename

    def fail_for_new(self: Path, target: Path) -> Path:
        if self.name == "new":
            raise OSError("disk trouble")
        return rename(self, target)

    monkeypatch.setattr(Path, "rename", fail_for_new)
    with pytest.raises(OSError, match="disk trouble"):
        exports.write_all(files, out)
    assert (out / "airports.json").read_text() == "old"


def test_failed_check_writes_nothing(
    small_db: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(exports, "reconcile", lambda *_: [exports.Check("broken", 1, 2)])
    assert build_exports.main(["--db", str(small_db), "--out", str(tmp_path / "out")]) == 1
    assert not (tmp_path / "out").exists()


def test_reconcile_notices_a_lost_row(load_rows: LoadRows) -> None:
    con = load_rows([flight(), flight(carrier="AA")], prepare=False)
    files = exports.build_all(con)
    assert all(check.ok for check in exports.reconcile(con, files))
    route = files["routes/ATL.json"]
    assert isinstance(route, schemas.RouteFile)
    route.carriers.rows.pop()
    failed = [check.name for check in exports.reconcile(con, files) if not check.ok]
    assert "routes carriers: flights per airport" in failed


def test_reconcile_notices_a_published_tail_number(load_rows: LoadRows) -> None:
    con = load_rows([flight(Tail_Number="N1TEST")], prepare=False)
    files = exports.build_all(con)
    assert all(check.ok for check in exports.reconcile(con, files))
    route = files["routes/ATL.json"]
    assert isinstance(route, schemas.RouteFile)
    route.metadata["note"] = "for example (N1TEST)"
    failed = [check for check in exports.reconcile(con, files) if not check.ok]
    assert [check.actual for check in failed] == [["N1TEST"]]


def test_missing_database_is_reported(tmp_path: Path) -> None:
    assert build_exports.main(["--db", str(tmp_path / "none.duckdb")]) == 1
