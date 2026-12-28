"""Cleaning rules for BTS on-time rows.

The Python helpers define each rule. ``MACRO_SQL`` holds equivalent DuckDB macros, which the
loader uses because calling Python for ~14M rows is slow. ``tests/test_cleaning.py`` runs the
same cases through both so they cannot drift apart.
"""

from __future__ import annotations

from collections.abc import Sequence
from datetime import time
from typing import NamedTuple

from flight_check.config import (
    CRS_ELAPSED_MAX_MINUTES,
    CRS_IMPLIED_MPH_MAX,
    CRS_ROUTE_MEDIAN_MAX_RATIO,
    DEP_WINDOWS,
    SEASONS,
    SEVERE_DELAY_MINUTES,
)

RawValue = str | int | float | None

# Post-flight columns by their BTS names. A pre-departure model must not use any of them.
LEAKAGE_BTS_COLUMNS = frozenset(
    {
        "DepTime",
        "DepDelay",
        "ArrTime",
        "ArrDelay",
        "ArrDel15",
        "ActualElapsedTime",
        "AirTime",
        "TaxiOut",
        "TaxiIn",
        "CarrierDelay",
        "WeatherDelay",
        "NASDelay",
        "SecurityDelay",
        "LateAircraftDelay",
        "Cancelled",
        "CancellationCode",
        "Diverted",
        "DivReachedDest",
        "DivArrDelay",
        "Duplicate",
        # Blank only on cancelled flights, so it gives the outcome away.
        "Tail_Number",
    }
)

# The same information under the names used in our ``flights`` table, plus derived outcomes.
LEAKAGE_TABLE_COLUMNS = frozenset(
    {
        "dep_minute",
        "dep_next_day",
        "dep_delay",
        "arr_minute",
        "arr_next_day",
        "arr_delay",
        "actual_elapsed_time",
        "cancelled",
        "cancellation_code",
        "diverted",
        "div_reached_dest",
        "div_arr_delay",
        "duplicate_flag",
        "tail_number",
        "carrier_delay",
        "weather_delay",
        "nas_delay",
        "security_delay",
        "late_aircraft_delay",
        "causes_missing",
        "is_delay_15",
        "is_severe_3hr_or_cancel",
    }
)

LEAKAGE_COLUMNS = LEAKAGE_BTS_COLUMNS | LEAKAGE_TABLE_COLUMNS


class LocalTime(NamedTuple):
    """A local clock time. ``next_day`` is true only for BTS ``2400``."""

    minute_of_day: int
    next_day: bool

    @property
    def clock(self) -> time:
        """The time as a ``datetime.time``; hour is always 0-23."""
        return time(self.minute_of_day // 60, self.minute_of_day % 60)


def parse_whole_number(value: RawValue) -> int | None:
    """Parse BTS numerics such as ``"-4.00"``; blank is None, fractions raise ``ValueError``."""
    if value is None or (isinstance(value, str) and not value.strip()):
        return None
    number = float(value)
    if number != number:  # NaN is how dataframe libraries spell a missing number
        return None
    if not number.is_integer():
        raise ValueError(f"expected a whole number, got {value!r}")
    return int(number)


def parse_flag(value: RawValue) -> bool | None:
    """Parse a BTS 0/1 indicator such as ``"1.00"``; anything but 0, 1 or blank raises."""
    number = parse_whole_number(value)
    if number is None:
        return None
    if number not in (0, 1):
        raise ValueError(f"expected 0 or 1, got {value!r}")
    return number == 1


def parse_hhmm(value: RawValue) -> LocalTime | None:
    """Parse local ``hhmm``: ``5`` is 00:05, ``2400`` is 00:00 the next day, blank is None."""
    number = parse_whole_number(value)
    if number is None:
        return None
    if number == 2400:
        return LocalTime(0, True)
    hour, minute = divmod(number, 100)
    if not (0 <= hour <= 23 and minute <= 59):
        raise ValueError(f"invalid hhmm time: {value!r}")
    return LocalTime(hour * 60 + minute, False)


def dep_window(crs_dep_time: RawValue) -> str | None:
    """Return the departure window for a scheduled ``hhmm`` departure time."""
    parsed = parse_hhmm(crs_dep_time)
    if parsed is None:
        return None
    minute = parsed.minute_of_day
    for name, start, end in DEP_WINDOWS:
        inside = start <= minute < end if start < end else minute >= start or minute < end
        if inside:
            return name
    raise AssertionError(f"DEP_WINDOWS does not cover minute {minute}")


def season(month: int) -> str:
    """Return the meteorological season for a month number."""
    for name, months in SEASONS.items():
        if month in months:
            return name
    raise ValueError(f"invalid month: {month}")


def is_delay_15(arr_del15: bool | None, cancelled: bool, diverted: bool) -> bool | None:
    """BTS late-arrival flag; None for flights that never completed as scheduled."""
    return None if cancelled or diverted else arr_del15


def is_severe_3hr_or_cancel(
    arr_delay: int | None, cancelled: bool, diverted: bool
) -> bool | None:
    """True if cancelled or 3+ hours late; None if diverted, since BTS gives no ArrDelay."""
    if cancelled:
        return True
    if diverted or arr_delay is None:
        return None
    return arr_delay >= SEVERE_DELAY_MINUTES


def clean_cause_minutes(
    minutes: int | None, arr_del15: bool | None, cancelled: bool, diverted: bool
) -> int | None:
    """Fill a blank cause with 0 only for operated late flights; cancelled is always None."""
    if cancelled:
        return None
    if minutes is None and arr_del15 and not diverted:
        return 0
    return minutes


def causes_missing(
    causes: Sequence[int | None], arr_del15: bool | None, cancelled: bool, diverted: bool
) -> bool:
    """True if an operated late flight has no cause minutes: all blank, or summing to zero."""
    late = bool(arr_del15) and not cancelled and not diverted
    return late and sum(minutes or 0 for minutes in causes) == 0


def is_plausible_schedule(
    crs_elapsed: int | None, distance: int | None, route_median: float | None
) -> bool:
    """True if a scheduled duration is usable; never None, so negating it is safe.

    ``route_median`` is the median ``crs_elapsed_time`` for the same origin and destination
    airport IDs, in that direction, over rows that pass the other rules. Pass None for routes
    with fewer than ``MIN_SAMPLE_SIZE`` such rows: only the median check is then skipped.
    """
    if crs_elapsed is None or not 0 < crs_elapsed <= CRS_ELAPSED_MAX_MINUTES:
        return False
    if distance is None or distance <= 0:
        return False
    if distance * 60.0 / crs_elapsed > CRS_IMPLIED_MPH_MAX:
        return False
    return route_median is None or crs_elapsed <= CRS_ROUTE_MEDIAN_MAX_RATIO * route_median


def _dep_window_case() -> str:
    """Build the SQL CASE for departure windows from the config constant."""
    branches = []
    for name, start, end in DEP_WINDOWS:
        joiner = "AND" if start < end else "OR"
        branches.append(f"WHEN m >= {start} {joiner} m < {end} THEN '{name}'")
    return f"CASE WHEN m IS NULL THEN NULL {' '.join(branches)} END"


def _season_case() -> str:
    """Build the SQL CASE for seasons from the config constant."""
    branches = [
        f"WHEN mon IN ({', '.join(map(str, months))}) THEN '{name}'"
        for name, months in SEASONS.items()
    ]
    return f"CASE {' '.join(branches)} END"


# Numbers go through DOUBLE because a direct integer cast silently rounds "1.50" to 2.
# ``label`` names the column in error messages.
MACRO_SQL = (
    "CREATE OR REPLACE TEMP MACRO bts_text(s) AS NULLIF(TRIM(s), '')",
    "CREATE OR REPLACE TEMP MACRO bts_num(s) AS CAST(NULLIF(TRIM(s), '') AS DOUBLE)",
    """CREATE OR REPLACE TEMP MACRO bts_int(s, label) AS CASE
        WHEN bts_num(s) IS NULL THEN NULL
        WHEN bts_num(s) = floor(bts_num(s)) THEN CAST(bts_num(s) AS INTEGER)
        ELSE error(label || ': expected a whole number, got ' || s) END""",
    """CREATE OR REPLACE TEMP MACRO bts_flag(s, label) AS CASE
        WHEN bts_num(s) IS NULL THEN NULL
        WHEN bts_num(s) = 0 THEN FALSE
        WHEN bts_num(s) = 1 THEN TRUE
        ELSE error(label || ': expected 0 or 1, got ' || s) END""",
    """CREATE OR REPLACE TEMP MACRO hhmm_minute(s, label) AS CASE
        WHEN bts_int(s, label) IS NULL THEN NULL
        WHEN bts_int(s, label) = 2400 THEN 0
        WHEN bts_int(s, label) BETWEEN 0 AND 2359 AND bts_int(s, label) % 100 < 60
            THEN (bts_int(s, label) // 100) * 60 + bts_int(s, label) % 100
        ELSE error(label || ': invalid hhmm time ' || s) END""",
    "CREATE OR REPLACE TEMP MACRO hhmm_next_day(s, label) AS bts_int(s, label) = 2400",
    """CREATE OR REPLACE TEMP MACRO bts_date(s) AS CASE
        WHEN bts_text(s) IS NULL THEN NULL
        ELSE COALESCE(
            TRY_CAST(TRIM(s) AS DATE),
            CAST(TRY_STRPTIME(TRIM(s), '%Y%m%d') AS DATE),
            error('FlightDate: unrecognised date ' || s)) END""",
    f"CREATE OR REPLACE TEMP MACRO dep_window_of(m) AS {_dep_window_case()}",
    f"CREATE OR REPLACE TEMP MACRO season_of(mon) AS {_season_case()}",
    """CREATE OR REPLACE TEMP MACRO delay_15_of(del15, cancelled, diverted) AS
        CASE WHEN cancelled OR diverted THEN NULL ELSE del15 END""",
    f"""CREATE OR REPLACE TEMP MACRO severe_of(arr_delay, cancelled, diverted) AS
        CASE WHEN cancelled THEN TRUE
             WHEN diverted THEN NULL
             ELSE arr_delay >= {SEVERE_DELAY_MINUTES} END""",
    """CREATE OR REPLACE TEMP MACRO cause_of(minutes, del15, cancelled, diverted) AS
        CASE WHEN cancelled THEN NULL
             WHEN minutes IS NULL AND del15 AND NOT diverted THEN 0
             ELSE minutes END""",
    """CREATE OR REPLACE TEMP MACRO causes_missing_of(
            carrier, weather, nas, security, late_aircraft, del15, cancelled, diverted) AS
        COALESCE(del15, FALSE) AND NOT cancelled AND NOT diverted
        AND COALESCE(carrier, 0) + COALESCE(weather, 0) + COALESCE(nas, 0)
            + COALESCE(security, 0) + COALESCE(late_aircraft, 0) = 0""",
    # Every branch is non-null, so WHERE NOT is_plausible_schedule(...) keeps the blank rows.
    f"""CREATE OR REPLACE TEMP MACRO is_plausible_schedule(crs_elapsed, distance, route_median) AS
        CASE WHEN crs_elapsed IS NULL OR crs_elapsed <= 0
                OR crs_elapsed > {CRS_ELAPSED_MAX_MINUTES} THEN FALSE
             WHEN distance IS NULL OR distance <= 0 THEN FALSE
             WHEN distance * 60.0 / crs_elapsed > {CRS_IMPLIED_MPH_MAX} THEN FALSE
             WHEN route_median IS NULL THEN TRUE
             ELSE crs_elapsed <= {CRS_ROUTE_MEDIAN_MAX_RATIO} * route_median END""",
)
