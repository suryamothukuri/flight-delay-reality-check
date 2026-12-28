"""Cleaning rules, and agreement between the Python helpers and the SQL macros."""

from __future__ import annotations

import itertools
from collections.abc import Callable
from datetime import time

import duckdb
import pytest

from flight_check import cleaning
from flight_check.config import CAVEATS, STRUCTURAL_BREAKS, Month, month_range

SPEC_LEAKAGE = {
    "DepTime", "DepDelay", "ArrTime", "ArrDelay", "ArrDel15", "ActualElapsedTime", "AirTime",
    "TaxiOut", "TaxiIn", "CarrierDelay", "WeatherDelay", "NASDelay", "SecurityDelay",
    "LateAircraftDelay", "Cancelled", "CancellationCode", "Diverted",
}  # fmt: skip

# flights columns known before departure. Tail_Number is the aircraft actually used, and may be
# blank for cancelled flights, so check it before using it as a model feature.
PRE_DEPARTURE = {
    "year_month", "flight_date", "marketing_airline", "operating_airline", "tail_number",
    "origin_airport_id", "origin", "dest_airport_id", "dest", "crs_dep_minute",
    "crs_dep_next_day", "dep_time_blk", "crs_arr_minute", "crs_arr_next_day",
    "crs_elapsed_time", "distance", "dep_window", "season",
}  # fmt: skip


@pytest.mark.parametrize(
    ("raw", "expected", "next_day"),
    [
        ("5", time(0, 5), False),
        (5, time(0, 5), False),
        ("0005", time(0, 5), False),
        ("0", time(0, 0), False),
        ("930", time(9, 30), False),
        ("1155.00", time(11, 55), False),
        ("2359", time(23, 59), False),
        ("2400", time(0, 0), True),
        (2400, time(0, 0), True),
    ],
)
def test_parse_hhmm(raw: cleaning.RawValue, expected: time, next_day: bool) -> None:
    parsed = cleaning.parse_hhmm(raw)
    assert parsed is not None
    assert (parsed.clock, parsed.next_day) == (expected, next_day)


@pytest.mark.parametrize("raw", [None, "", "  ", float("nan")])
def test_parse_hhmm_blank(raw: cleaning.RawValue) -> None:
    assert cleaning.parse_hhmm(raw) is None


@pytest.mark.parametrize("raw", ["1260", "2401", "2500", "-5", "12.5", "abc"])
def test_parse_hhmm_rejects_impossible_times(raw: str) -> None:
    with pytest.raises(ValueError):
        cleaning.parse_hhmm(raw)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (2400, "late_night"),
        ("2400", "late_night"),
        ("0459", "late_night"),
        ("0500", "early_morning"),
        ("0859", "early_morning"),
        ("0900", "midday"),
        ("1459", "midday"),
        ("1500", "afternoon_evening"),
        ("2059", "afternoon_evening"),
        ("2100", "late_night"),
        (None, None),
    ],
)
def test_dep_window(raw: cleaning.RawValue, expected: str | None) -> None:
    assert cleaning.dep_window(raw) == expected


def test_season() -> None:
    names = [cleaning.season(month) for month in (12, 2, 3, 5, 6, 8, 9, 11)]
    assert names == ["winter"] * 2 + ["spring"] * 2 + ["summer"] * 2 + ["fall"] * 2
    with pytest.raises(ValueError):
        cleaning.season(13)


@pytest.mark.parametrize(
    ("arr_delay", "cancelled", "diverted", "expected"),
    [
        (179, False, False, False),
        (180, False, False, True),
        (None, True, False, True),
        (None, False, True, None),
        (None, False, False, None),
    ],
)
def test_severe(
    arr_delay: int | None, cancelled: bool, diverted: bool, expected: bool | None
) -> None:
    assert cleaning.is_severe_3hr_or_cancel(arr_delay, cancelled, diverted) is expected


def test_delay_15_is_null_unless_the_flight_completed() -> None:
    assert cleaning.is_delay_15(True, False, False) is True
    assert cleaning.is_delay_15(False, False, False) is False
    assert cleaning.is_delay_15(False, True, False) is None
    assert cleaning.is_delay_15(None, False, True) is None


def test_blank_causes_become_zero_only_on_operated_late_flights() -> None:
    assert cleaning.clean_cause_minutes(None, True, False, False) == 0
    assert cleaning.clean_cause_minutes(20, True, False, False) == 20
    assert cleaning.clean_cause_minutes(None, False, False, False) is None
    assert cleaning.clean_cause_minutes(None, None, False, True) is None
    assert cleaning.clean_cause_minutes(0, None, True, False) is None


@pytest.mark.parametrize("raw", ["0.5", "2", "-1"])
def test_parse_flag_rejects_non_binary(raw: str) -> None:
    with pytest.raises(ValueError):
        cleaning.parse_flag(raw)


# --- Python/SQL parity ---
RAW_CASES = [
    None, "", " ", "0", "0.00", "1", "1.00", "2", "-4.00", "1.50", "5", "0005", "0500", "0859",
    "0900", "1260", "1459", "1500", "2059", "2100", "2359", "2400", "2401", "2500", "abc",
]  # fmt: skip


def _hhmm_minute(raw: str | None) -> int | None:
    parsed = cleaning.parse_hhmm(raw)
    return parsed and parsed.minute_of_day


def _hhmm_next_day(raw: str | None) -> bool | None:
    parsed = cleaning.parse_hhmm(raw)
    return parsed and parsed.next_day


@pytest.mark.parametrize("raw", RAW_CASES)
@pytest.mark.parametrize(
    ("helper", "sql"),
    [
        (cleaning.parse_whole_number, "bts_int(s, 'x')"),
        (cleaning.parse_flag, "bts_flag(s, 'x')"),
        (_hhmm_minute, "hhmm_minute(s, 'x')"),
        (cleaning.dep_window, "dep_window_of(hhmm_minute(s, 'x'))"),
    ],
)
def test_parsing_matches_sql(
    con: duckdb.DuckDBPyConnection,
    helper: Callable[[str | None], object],
    sql: str,
    raw: str | None,
) -> None:
    query = f"SELECT {sql} FROM (SELECT CAST(? AS VARCHAR) AS s)"
    try:
        expected = helper(raw)
    except ValueError:
        with pytest.raises(duckdb.Error):
            con.execute(query, [raw]).fetchall()
    else:
        assert con.execute(query, [raw]).fetchall() == [(expected,)]


@pytest.mark.parametrize("raw", [None, "0", "2359", "2400"])
def test_next_day_matches_sql(con: duckdb.DuckDBPyConnection, raw: str | None) -> None:
    query = "SELECT hhmm_next_day(CAST(? AS VARCHAR), 'x')"
    assert con.execute(query, [raw]).fetchall() == [(_hhmm_next_day(raw),)]


def test_outcome_rules_match_sql(con: duckdb.DuckDBPyConnection) -> None:
    minutes = (None, -5, 0, 179, 180)
    for value, late, cancelled, diverted in itertools.product(
        minutes, (None, False, True), (False, True), (False, True)
    ):
        [row] = con.execute(
            """SELECT delay_15_of(l, c, d), severe_of(v, c, d), cause_of(v, l, c, d)
            FROM (SELECT CAST(? AS INTEGER) v, CAST(? AS BOOLEAN) l, ?::BOOLEAN c, ?::BOOLEAN d)""",
            [value, late, cancelled, diverted],
        ).fetchall()
        assert row == (
            cleaning.is_delay_15(late, cancelled, diverted),
            cleaning.is_severe_3hr_or_cancel(value, cancelled, diverted),
            cleaning.clean_cause_minutes(value, late, cancelled, diverted),
        ), (value, late, cancelled, diverted)


def test_season_matches_sql(con: duckdb.DuckDBPyConnection) -> None:
    rows = con.execute("SELECT m, season_of(m) FROM range(1, 13) t(m) ORDER BY m").fetchall()
    assert rows == [(month, cleaning.season(month)) for month in range(1, 13)]


# --- Leakage and config ---
def test_leakage_covers_the_spec() -> None:
    assert SPEC_LEAKAGE <= cleaning.LEAKAGE_COLUMNS


def test_every_flights_column_is_classified(con: duckdb.DuckDBPyConnection) -> None:
    """A new column must be declared pre-departure or leaking before it can ship."""
    columns = {row[0] for row in con.execute("DESCRIBE flights").fetchall()}
    assert columns == PRE_DEPARTURE | cleaning.LEAKAGE_TABLE_COLUMNS
    assert not PRE_DEPARTURE & cleaning.LEAKAGE_COLUMNS


def test_locked_month_range() -> None:
    months = month_range(Month(2025, 1), Month(2026, 10))
    assert (len(months), str(months[0]), str(months[-1])) == (22, "2025-01", "2026-10")
    for bad in ((Month(2024, 12), Month(2025, 1)), (Month(2025, 2), Month(2025, 1))):
        with pytest.raises(ValueError):
            month_range(*bad)


def test_break_metadata() -> None:
    breaks = {item.id: item for item in STRUCTURAL_BREAKS}
    assert breaks["hawaiian_code_to_alaska"].date_status == "provisional"
    assert breaks["spirit_shutdown"].partial_month == "2026-05"
    assert str(breaks["section_511b_reclassification"].first_affected_flight_date) == "2027-01-01"
    assert CAVEATS
