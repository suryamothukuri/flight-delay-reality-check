"""Aggregate the flights database into the JSON files the site loads.

Everything runs on a read-only connection using temporary tables. ``build_all`` returns validated
models, ``reconcile`` checks them against the database, and ``write_all`` writes the files.
"""

from __future__ import annotations

import gzip
import json
import re
import tempfile
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypeVar

import duckdb
from pydantic import BaseModel

from flight_check import config
from flight_check import export_schemas as schemas
from flight_check.cleaning import MACRO_SQL
from flight_check.ingest import metadata_code

Con = duckdb.DuckDBPyConnection
TableT = TypeVar("TableT", bound=schemas.Table)

CAUSE_COLUMNS = ("carrier", "weather", "nas", "security", "late_aircraft")
Y1, Y2 = config.YOY_YEARS


# Everything a build can write, plus Finder's own file.
_EXPORT_PATH = re.compile(
    r"(airports|national_rankings|domino_chains|padding_trends|model_eval)\.json"
    r"|routes/[A-Z0-9]{3}\.json|(routes/)?\.DS_Store"
)


class ExportError(Exception):
    """The exports are inconsistent or too large to publish."""


# --- SQL fragments over the ``base`` table ---
def _ratio(top: str, bottom: str, digits: int = 4) -> str:
    return f"ROUND(({top}) / NULLIF({bottom}, 0), {digits})"


_N_COMPLETED = "COUNT(*) FILTER (completed)"
_N_LATE = "COUNT(*) FILTER (late)"

COUNTS_SQL = f"""COUNT(*) AS n,
    {_N_COMPLETED} AS completed_n,
    {_N_LATE} AS delayed_15_n,
    COUNT(*) FILTER (severe) AS severe_3hr_cancel_n,
    COUNT(*) FILTER (cancelled) AS cancelled_n,
    COUNT(*) FILTER (diverted) AS diverted_n,
    COUNT(*) FILTER (div_arr_delay >= {config.SEVERE_DELAY_MINUTES}) AS diverted_3hr_n,
    COUNT(*) FILTER (diverted AND NOT div_reached_dest) AS diverted_unreached_n"""

_DELAY_RATE = _ratio(_N_LATE, _N_COMPLETED)
_SEVERE_RATE = _ratio("COUNT(*) FILTER (severe)", "COUNT(severe)")
_CANCEL_RATE = _ratio("COUNT(*) FILTER (cancelled)", "COUNT(*)")
_LOW_SAMPLE = f"COUNT(*) < {config.MIN_SAMPLE_SIZE} AS low_sample"

RATES_SQL = f"""{_LOW_SAMPLE},
    {_DELAY_RATE} AS delay_15_rate,
    {_SEVERE_RATE} AS severe_3hr_cancel_rate,
    {_CANCEL_RATE} AS cancel_rate"""

PERCENTILES_SQL = ", ".join(
    f"ROUND(QUANTILE_CONT(arr_delay, {q / 100}) FILTER (completed), 1) AS arr_delay_p{q}"
    for q in (50, 90, 95)
)

# Late flights without cause minutes stay out of the shares and are counted beside them.
_ALL_CAUSES = " + ".join(f"SUM({name}_min) FILTER (has_causes)" for name in CAUSE_COLUMNS)
CAUSES_SQL = (
    f"COUNT(*) FILTER (causes_missing) AS causes_missing_n, "
    f"COALESCE({_ALL_CAUSES}, 0) AS cause_minutes, "
    + ", ".join(
        f"{_ratio(f'SUM({name}_min) FILTER (has_causes)', _ALL_CAUSES)} AS {name}_share"
        for name in CAUSE_COLUMNS
    )
)

HEAT_SQL = f"""COUNT(*) AS n, {_N_COMPLETED} AS completed_n, {_N_LATE} AS delayed_15_n,
    {RATES_SQL}"""


def group_sql(column: str) -> str:
    branches = " ".join(f"WHEN '{raw}' THEN '{g}'" for raw, g in config.CARRIER_GROUPS.items())
    return f"CASE {column} {branches} ELSE {column} END"


def _in_list(values: tuple[str, ...]) -> str:
    return ", ".join(f"'{value}'" for value in values)


# --- Setup ---
def open_readonly(db_path: Path) -> Con:
    """Open the database so that it cannot be modified."""
    return duckdb.connect(str(db_path), read_only=True)


def prepare(con: Con) -> None:
    """Create the temporary tables every export reads."""
    for statement in MACRO_SQL:
        con.execute(statement)
    first, last = config.YOY_MONTHS
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE base AS SELECT
            flight_date, year_month, season, dep_window,
            CASE WHEN MONTH(flight_date) BETWEEN {first} AND {last}
                    AND YEAR(flight_date) IN ({Y1}, {Y2}) THEN YEAR(flight_date) END AS yoy_year,
            MONTH(flight_date) AS month_number,
            ISODOW(flight_date) AS weekday, crs_dep_minute // 60 AS hour,
            origin_airport_id AS origin_id, dest_airport_id AS dest_id, distance,
            marketing_airline AS marketing_raw, operating_airline AS operating_raw,
            {group_sql("marketing_airline")} AS marketing,
            {group_sql("operating_airline")} AS operating,
            NOT cancelled AND NOT diverted AS completed,
            is_delay_15 AS late, is_severe_3hr_or_cancel AS severe,
            cancelled, diverted, div_reached_dest, div_arr_delay, arr_delay,
            causes_missing, is_delay_15 AND NOT causes_missing AS has_causes,
            carrier_delay AS carrier_min, weather_delay AS weather_min, nas_delay AS nas_min,
            security_delay AS security_min, late_aircraft_delay AS late_aircraft_min,
            crs_elapsed_time, actual_elapsed_time
        FROM flights"""
    )
    # One label per DOT airport ID; codes it no longer uses become aliases.
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE labels AS
        WITH seen AS (
            SELECT origin_airport_id AS airport_id, origin AS code, MAX(flight_date) AS last_seen
            FROM flights GROUP BY ALL
            UNION ALL
            SELECT dest_airport_id, dest, MAX(flight_date) FROM flights GROUP BY ALL
        ), named AS (
            SELECT airport_id, ARG_MAX(code, last_seen) AS iata,
                LIST_SORT(LIST(DISTINCT code)) AS codes
            FROM seen GROUP BY airport_id
        )
        SELECT airport_id, iata, LIST_FILTER(codes, lambda c: c <> iata) AS aliases,
            a.name, a.municipality, a.iso_region AS region, a.iso_country,
            ROUND(a.latitude_deg, 4) AS lat, ROUND(a.longitude_deg, 4) AS lon
        FROM named LEFT JOIN airports AS a ON a.iata_code = {metadata_code("iata")}"""
    )
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE top_airports AS
        SELECT v.volume_rank, v.airport_id, v.departures, l.iata, l.aliases
        FROM airport_departures AS v JOIN labels AS l USING (airport_id)
        WHERE v.volume_rank <= {config.TOP_AIRPORTS_LIMIT}"""
    )


def _fetch(con: Con, model: type[TableT], sql: str) -> TableT:
    """Run a query and validate it as ``model``."""
    result = con.execute(sql)
    columns = [item[0] for item in result.description]
    return model(columns=columns, rows=[list(row) for row in result.fetchall()])


def _fetch_by_key(con: Con, model: type[TableT], sql: str) -> dict[int, TableT]:
    """Run a query whose first column is an airport ID and return one table per airport."""
    result = con.execute(sql)
    columns = [item[0] for item in result.description][1:]
    rows: dict[int, list[list[Any]]] = defaultdict(list)
    for key, *row in result.fetchall():
        rows[key].append(row)
    return {key: model(columns=columns, rows=value) for key, value in rows.items()}


# --- Metadata ---
def _window(con: Con) -> dict[str, Any]:
    [(first, last, months)] = con.execute(
        "SELECT MIN(year_month), MAX(year_month), COUNT(DISTINCT year_month) FROM base"
    ).fetchall()
    return {"first_month": first, "last_month": last, "months": months}


DEFINITIONS = {
    "completed_n": "Flights neither cancelled nor diverted.",
    "delay_15_rate": (
        "Share of completed flights arriving 15+ minutes late. DOT reports count cancelled and "
        "diverted flights as not on time, so their figures differ. A completed flight with no "
        "arrival record counts as not late, and is left out of severe_3hr_cancel_rate."
    ),
    "severe_3hr_cancel_rate": (
        "Share of flights cancelled or arriving 3+ hours late. Diverted flights are left out and "
        "counted separately, because BTS gives them no regular arrival delay."
    ),
    "cancel_rate": "Share of all scheduled flights that were cancelled.",
    "arr_delay_p50_p90_p95": "Arrival delay percentiles in minutes, completed flights only.",
    "cause_shares": (
        "Share of delay minutes on flights 15+ minutes late. Late flights with no cause minutes "
        "are left out and counted in causes_missing_n."
    ),
    "low_sample": f"Fewer than {config.MIN_SAMPLE_SIZE} flights.",
}


def _metadata(con: Con, **extra: object) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "source": "U.S. DOT BTS Marketing Carrier On-Time Performance; airports: OurAirports",
        "data_window": _window(con),
        "definitions": DEFINITIONS,
        "carrier_names": config.CARRIER_NAMES,
        **extra,
    }


def _dump(items: tuple[BaseModel, ...]) -> list[dict[str, Any]]:
    return [item.model_dump(mode="json") for item in items]


# --- airports.json ---
def build_airports(con: Con) -> schemas.AirportsFile:
    """Top 50 origins plus labels for every airport."""
    months = _fetch_by_key(
        con,
        schemas.AirportMonths,
        f"""SELECT origin_id, year_month, COUNT(*) AS n, {_N_COMPLETED} AS completed_n, {RATES_SQL}
        FROM base WHERE origin_id IN (SELECT airport_id FROM top_airports)
        GROUP BY ALL ORDER BY origin_id, year_month""",
    )
    result = con.execute(
        f"""WITH stats AS (
            SELECT origin_id, {COUNTS_SQL}, {RATES_SQL} FROM base GROUP BY origin_id
        ), ranked AS (
            SELECT origin_id, dest_id, COUNT(*) AS n,
                ROW_NUMBER() OVER (PARTITION BY origin_id ORDER BY COUNT(*) DESC, dest_id) AS r
            FROM base GROUP BY origin_id, dest_id
        ), dests AS (
            SELECT origin_id, LIST(dest_id ORDER BY r) AS top_dest_ids
            FROM ranked WHERE r <= {config.TOP_DESTINATIONS} GROUP BY origin_id
        )
        SELECT t.volume_rank, l.*, s.n AS departures_n, s.completed_n, s.delay_15_rate,
            s.severe_3hr_cancel_rate, s.cancel_rate, s.cancelled_n, s.diverted_n,
            s.diverted_3hr_n, s.diverted_unreached_n, d.top_dest_ids
        FROM top_airports AS t JOIN labels AS l USING (airport_id)
        JOIN stats AS s ON s.origin_id = t.airport_id
        JOIN dests AS d ON d.origin_id = t.airport_id
        ORDER BY t.volume_rank"""
    )
    names = [item[0] for item in result.description]
    airports = [
        schemas.Airport(**(record := dict(zip(names, row, strict=True))),
                        monthly_trend=months[record["airport_id"]])
        for row in result.fetchall()
    ]  # fmt: skip
    labels = _fetch(
        con,
        schemas.AirportLabels,
        """SELECT * REPLACE (ARRAY_TO_STRING(aliases, ',') AS aliases)
        FROM labels ORDER BY airport_id""",
    )
    metadata = _metadata(
        con,
        ranking="Departures by DOT airport ID, so an airport that changed code counts once.",
        aliases="Earlier codes for the same airport in this data. Comma-separated in tables.",
    )
    return schemas.AirportsFile(metadata=metadata, airports=airports, airport_labels=labels)


# --- national_rankings.json ---
def create_cells(con: Con, carrier: str) -> None:
    """Completed flights per route, month, departure window and carrier: the matching unit."""
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE cells AS
        SELECT origin_id, dest_id, year_month, dep_window, yoy_year, {carrier} AS carrier,
            COUNT(*) AS n, {_N_LATE} AS late_n
        FROM base WHERE completed GROUP BY ALL"""
    )


def matched_table(con: Con, source: str = "cells") -> schemas.Matched:
    """Each carrier against everyone else in the cells they share, weighted by its flights."""

    def gap(where: str) -> str:
        return f"SUM(late_n - n * other_rate) FILTER ({where}) / SUM(n) FILTER ({where})"

    return _fetch(
        con,
        schemas.Matched,
        f"""WITH totals AS (
            SELECT *, SUM(n) OVER cell - n AS other_n, SUM(late_n) OVER cell - late_n AS other_late
            FROM {source}
            WINDOW cell AS (PARTITION BY origin_id, dest_id, year_month, dep_window)
        ), rated AS (
            SELECT *, other_n > 0 AS shared, other_late / NULLIF(other_n, 0) AS other_rate
            FROM totals
        ), summary AS (
            SELECT carrier, SUM(n) AS completed_n,
                COALESCE(SUM(n) FILTER (shared), 0) AS shared_completed_n,
                COUNT(*) FILTER (shared) AS n_shared_cells,
                ROUND(100 * shared_completed_n / SUM(n), 1) AS coverage_pct,
                100 * shared_completed_n / SUM(n) < {config.MATCHED_MIN_COVERAGE_PCT}
                    AS low_coverage,
                ROUND(SUM(late_n) FILTER (shared) / SUM(n) FILTER (shared), 4)
                    AS self_competed_rate,
                ROUND(SUM(n * other_rate) FILTER (shared) / SUM(n) FILTER (shared), 4)
                    AS competitors_competed_rate,
                {gap("shared")} AS raw_gap,
                ROUND({gap(f"shared AND yoy_year = {Y1}")}, 4) AS matched_gap_jan_oct_2025,
                ROUND({gap(f"shared AND yoy_year = {Y2}")}, 4) AS matched_gap_jan_oct_2026
            FROM rated GROUP BY carrier
        )
        SELECT carrier,
            CASE WHEN raw_gap IS NOT NULL AND NOT low_coverage THEN RANK() OVER (
                PARTITION BY raw_gap IS NOT NULL AND NOT low_coverage ORDER BY raw_gap) END
                AS rank_matched,
            completed_n, shared_completed_n, n_shared_cells, coverage_pct, low_coverage,
            self_competed_rate, competitors_competed_rate, ROUND(raw_gap, 4) AS matched_gap,
            matched_gap_jan_oct_2025, matched_gap_jan_oct_2026
        FROM summary ORDER BY rank_matched NULLS LAST, carrier""",
    )


def head_to_head_table(con: Con) -> schemas.HeadToHead:
    """Every pair of carriers over the cells both fly.

    Each cell gets the weight ``LEAST(n_a, n_b)``, applied to both sides, so the two rates cover
    an identical mix and a one-flight cell carries a weight of one.
    """

    def rate(side: str, where: str) -> str:
        return (
            f"SUM(w * late_{side} / n_{side}) FILTER ({where}) / NULLIF(SUM(w) FILTER ({where}), 0)"
        )

    def gap(where: str) -> str:
        return f"{rate('a', where)} - {rate('b', where)}"

    def national(where: str) -> str:
        return f"SUM(late_n) FILTER ({where}) / NULLIF(SUM(n) FILTER ({where}), 0)"

    def reversed_(matched: str, raw: str) -> str:
        return (
            f"{matched} * ({raw}) < 0 "
            f"AND LEAST(ABS({matched}), ABS({raw})) >= {config.REVERSAL_MIN_GAP}"
        )

    in_1, in_2 = f"yoy_year = {Y1}", f"yoy_year = {Y2}"
    return _fetch(
        con,
        schemas.HeadToHead,
        f"""WITH pairs AS (
            SELECT a.origin_id, a.dest_id, a.yoy_year, a.carrier AS ca, b.carrier AS cb,
                a.n AS n_a, b.n AS n_b, a.late_n AS late_a, b.late_n AS late_b,
                LEAST(a.n, b.n) AS w
            FROM cells AS a JOIN cells AS b USING (origin_id, dest_id, year_month, dep_window)
            WHERE a.carrier < b.carrier
        ), routes AS (
            SELECT ca, cb, SUM(w * late_a / n_a) - SUM(w * late_b / n_b) AS diff
            FROM pairs GROUP BY ca, cb, origin_id, dest_id
        ), wins AS (
            SELECT ca, cb, COUNT(*) AS routes_shared, COUNT(*) FILTER (diff < -1e-9) AS won_a,
                COUNT(*) FILTER (diff > 1e-9) AS won_b
            FROM routes GROUP BY ca, cb
        ), summary AS (
            SELECT ca, cb, SUM(w) AS weight, {rate("a", "TRUE")} AS rate_a,
                {rate("b", "TRUE")} AS rate_b, {gap("TRUE")} AS gap,
                {gap(in_1)} AS gap_1, {gap(in_2)} AS gap_2
            FROM pairs GROUP BY ca, cb
        ), nat AS (
            SELECT carrier, {national("TRUE")} AS r, {national(in_1)} AS r1, {national(in_2)} AS r2
            FROM cells GROUP BY carrier
        )
        SELECT ca AS carrier_a, cb AS carrier_b, routes_shared, won_a AS routes_won_a,
            won_b AS routes_won_b, ROUND(100 * won_a / routes_shared, 1) AS routes_won_a_pct,
            weight AS matched_weight_n, weight < {config.MIN_SAMPLE_SIZE} AS low_sample,
            ROUND(rate_a, 4) AS rate_a, ROUND(rate_b, 4) AS rate_b, ROUND(gap, 4) AS gap,
            ROUND(x.r - y.r, 4) AS national_gap,
            ROUND(gap_1, 4) AS gap_jan_oct_2025, ROUND(gap_2, 4) AS gap_jan_oct_2026,
            COALESCE(routes_shared >= {config.REVERSAL_MIN_ROUTES}
                AND weight >= {config.REVERSAL_MIN_FLIGHTS}
                AND {reversed_("gap", "x.r - y.r")} AND {reversed_("gap_1", "x.r1 - y.r1")}
                AND {reversed_("gap_2", "x.r2 - y.r2")}, FALSE) AS stable_reversal
        FROM summary JOIN wins USING (ca, cb)
        JOIN nat AS x ON x.carrier = ca JOIN nat AS y ON y.carrier = cb
        ORDER BY ca, cb""",
    )


# The label is the key, so a row can't be read without seeing which months it covers.
ALL_MONTHS = "All months"
JAN_OCT_1, JAN_OCT_2 = f"{Y1} (Jan-Oct)", f"{Y2} (Jan-Oct)"
PAIR_WINDOWS = {
    ALL_MONTHS: "TRUE",
    f"{Y1} (12 mo)": f"year_month LIKE '{Y1}-%'",
    JAN_OCT_1: f"yoy_year = {Y1}",
    JAN_OCT_2: f"yoy_year = {Y2}",
}


def _windowed_pairs_sql(scope: str) -> str:
    """Head-to-head per ``scope`` (an airport ID or a constant), pair and time window.

    Same method as ``head_to_head_table``. ``stable`` needs the matched and overall gaps to
    disagree in all months and in both January-October windows.
    """
    windows = " UNION ALL ".join(
        f"SELECT {i} AS position, '{label}' AS label, {scope} AS scope, * FROM cells WHERE {where}"
        for i, (label, where) in enumerate(PAIR_WINDOWS.items())
    )
    checked = _in_list((ALL_MONTHS, JAN_OCT_1, JAN_OCT_2))
    return f"""WITH windowed AS ({windows}), routes AS (
            SELECT position, label, scope, a.carrier AS ca, b.carrier AS cb,
                SUM(LEAST(a.n, b.n)) AS w,
                SUM(LEAST(a.n, b.n) * a.late_n / a.n) AS late_a,
                SUM(LEAST(a.n, b.n) * b.late_n / b.n) AS late_b
            FROM windowed AS a JOIN windowed AS b
                USING (position, label, scope, origin_id, dest_id, year_month, dep_window)
            WHERE a.carrier < b.carrier
            GROUP BY position, label, scope, ca, cb, origin_id, dest_id
        ), pairs AS (
            SELECT position, label, scope, ca, cb, COUNT(*) AS routes_shared,
                COUNT(*) FILTER (late_a - late_b < -1e-9) AS won_a,
                COUNT(*) FILTER (late_a - late_b > 1e-9) AS won_b,
                SUM(w) AS weight, SUM(late_a) / SUM(w) AS rate_a, SUM(late_b) / SUM(w) AS rate_b
            FROM routes GROUP BY position, label, scope, ca, cb
        ), overall AS (
            SELECT label, scope, carrier, SUM(late_n) / SUM(n) AS rate
            FROM windowed GROUP BY label, scope, carrier
        ), gaps AS (
            SELECT p.*, rate_a - rate_b AS gap, x.rate - y.rate AS overall_gap
            FROM pairs AS p JOIN overall AS x USING (label, scope)
            JOIN overall AS y USING (label, scope)
            WHERE x.carrier = ca AND y.carrier = cb
        )
        SELECT *,
            MAX(routes_shared) FILTER (position = 0) OVER pair AS all_routes,
            MAX(weight) FILTER (position = 0) OVER pair AS all_weight,
            all_routes >= {config.REVERSAL_MIN_ROUTES}
                AND all_weight >= {config.REVERSAL_MIN_FLIGHTS}
                AND COUNT(*) FILTER (label IN ({checked}) AND gap * overall_gap < 0
                    AND LEAST(ABS(gap), ABS(overall_gap)) >= {config.REVERSAL_MIN_GAP})
                    OVER pair = 3 AS stable
        FROM gaps WINDOW pair AS (PARTITION BY scope, ca, cb)"""


_WINDOWED_COLUMNS = f"""label AS "window", ca AS carrier_a, cb AS carrier_b, routes_shared,
    won_a AS routes_won_a, won_b AS routes_won_b, weight AS matched_weight_n,
    weight < {config.MIN_SAMPLE_SIZE} AS low_sample, ROUND(rate_a, 4) AS rate_a,
    ROUND(rate_b, 4) AS rate_b, ROUND(gap, 4) AS gap, ROUND(overall_gap, 4) AS overall_gap,
    stable AS stable_reversal"""


def head_to_head_windows(con: Con) -> schemas.HeadToHeadWindows:
    """Every pair of carriers in each labeled time window."""
    return _fetch(
        con,
        schemas.HeadToHeadWindows,
        f"SELECT {_WINDOWED_COLUMNS} FROM ({_windowed_pairs_sql('0')}) ORDER BY ca, cb, position",
    )


def airport_head_to_head(con: Con) -> schemas.AirportHeadToHead:
    """Pairs of carriers on departures from each Top 50 airport, in each time window."""
    return _fetch(
        con,
        schemas.AirportHeadToHead,
        f"""SELECT airport_id, iata, {_WINDOWED_COLUMNS}
        FROM ({_windowed_pairs_sql("origin_id")}) JOIN top_airports ON airport_id = scope
        WHERE all_routes >= {config.REVERSAL_MIN_ROUTES}
            AND all_weight >= {config.AIRPORT_PAIR_MIN_FLIGHTS}
        ORDER BY volume_rank, ca, cb, position""",
    )


def _yoy_sql(carrier: str) -> str:
    months = config.YOY_MONTHS[1] - config.YOY_MONTHS[0] + 1
    parts = []
    for name, sql in (
        ("delay_15_rate", (_N_LATE, _N_COMPLETED)),
        ("severe_3hr_cancel_rate", ("COUNT(*) FILTER (severe)", "COUNT(severe)")),
        ("cancel_rate", ("COUNT(*) FILTER (cancelled)", "COUNT(*)")),
    ):
        parts.append(f"({sql[0]}) / NULLIF({sql[1]}, 0) AS {name}")
    stats = ", ".join(parts)

    def change(name: str) -> str:
        return (
            f"CASE WHEN status = 'complete' THEN ROUND(b.{name}_rate - a.{name}_rate, 4) END "
            f"AS {name}_change"
        )

    return f"""WITH y AS (
            SELECT {carrier} AS carrier, yoy_year, COUNT(*) AS n,
                COUNT(DISTINCT year_month) AS months, {stats}
            FROM base WHERE yoy_year IS NOT NULL GROUP BY ALL
        )
        SELECT carrier,
            CASE WHEN a.months = {months} AND b.months = {months} THEN 'complete'
                ELSE 'partial' END AS status,
            COALESCE(a.months, 0) AS months_2025, COALESCE(b.months, 0) AS months_2026,
            COALESCE(a.n, 0) AS n_2025, COALESCE(b.n, 0) AS n_2026,
            ROUND(a.delay_15_rate, 4) AS delay_15_rate_2025,
            ROUND(b.delay_15_rate, 4) AS delay_15_rate_2026,
            ROUND(a.severe_3hr_cancel_rate, 4) AS severe_3hr_cancel_rate_2025,
            ROUND(b.severe_3hr_cancel_rate, 4) AS severe_3hr_cancel_rate_2026,
            ROUND(a.cancel_rate, 4) AS cancel_rate_2025,
            ROUND(b.cancel_rate, 4) AS cancel_rate_2026,
            {change("delay_15")}, {change("severe_3hr_cancel")}, {change("cancel")}
        FROM (SELECT * FROM y WHERE yoy_year = {Y1}) AS a
        FULL JOIN (SELECT * FROM y WHERE yoy_year = {Y2}) AS b USING (carrier)
        ORDER BY carrier"""


def _carrier_view(con: Con, carrier: str) -> schemas.CarrierView:
    """All national tables for ``marketing`` or ``operating``."""
    create_cells(con, carrier)
    groups = _in_list(tuple(sorted(set(config.CARRIER_GROUPS.values()))))
    monthly = f"SELECT year_month, {{}} AS carrier, {COUNTS_SQL}, {RATES_SQL} FROM base"
    order = "GROUP BY ALL ORDER BY year_month, carrier"
    return schemas.CarrierView(
        overall=_fetch(
            con,
            schemas.Overall,
            f"""SELECT {carrier} AS carrier, RANK() OVER (ORDER BY {_N_LATE} / {_N_COMPLETED})
                AS rank_delay_15, COUNT(DISTINCT year_month) AS months_active,
                CAST(MAX(flight_date) AS VARCHAR) AS last_flight_date,
                COUNT(DISTINCT year_month) < (SELECT COUNT(DISTINCT year_month) FROM base)
                    AS partial_window,
                {COUNTS_SQL}, {RATES_SQL}, {PERCENTILES_SQL}, {CAUSES_SQL}
            FROM base GROUP BY {carrier} ORDER BY rank_delay_15, carrier""",
        ),
        yoy=_fetch(con, schemas.YearOverYear, _yoy_sql(carrier)),
        monthly=_fetch(con, schemas.Monthly, f"{monthly.format(f'{carrier}_raw')} {order}"),
        monthly_combined=_fetch(
            con,
            schemas.Monthly,
            f"{monthly.format(carrier)} WHERE {carrier} IN ({groups}) {order}",
        ),
        matched=matched_table(con),
        head_to_head=head_to_head_table(con),
    )


def national_totals(con: Con) -> dict[str, int]:
    """Whole-window counts, straight from the base table."""
    result = con.execute(
        f"""SELECT {COUNTS_SQL}, COUNT(*) FILTER (causes_missing) AS causes_missing_n FROM base"""
    )
    names = [item[0] for item in result.description]
    return dict(zip(names, result.fetchall()[0], strict=True))


def inter_island_note(con: Con) -> dict[str, Any]:
    """Matched gaps with and without flights inside Hawaii, for the carriers that fly there."""
    create_cells(con, "marketing")
    con.execute(
        """CREATE OR REPLACE TEMP TABLE island_cells AS
        SELECT cells.*, COALESCE(o.region = 'US-HI' AND d.region = 'US-HI', FALSE) AS inter_island
        FROM cells LEFT JOIN labels AS o ON o.airport_id = origin_id
        LEFT JOIN labels AS d ON d.airport_id = dest_id"""
    )
    flown = con.execute("SELECT DISTINCT carrier FROM island_cells WHERE inter_island").fetchall()
    carriers = {row[0] for row in flown}
    with_islands = {row["carrier"]: row for row in matched_table(con).records()}
    without = matched_table(con, "(SELECT * FROM island_cells WHERE NOT inter_island)").records()
    return {
        "note": (
            "Alaska+Hawaiian and Southwest compete on short flights between Hawaiian islands, "
            "which can move their matched gaps a lot and in opposite directions. Both versions are "
            "given here; the tables include these flights."
        ),
        "gap_window": "All months in data_window, unless a field name says Jan-Oct.",
        "carriers": [
            {
                "carrier": row["carrier"],
                "matched_gap": with_islands[row["carrier"]]["matched_gap"],
                "matched_gap_excluding_inter_island": row["matched_gap"],
                "excluding_inter_island_jan_oct_2025": row["matched_gap_jan_oct_2025"],
                "excluding_inter_island_jan_oct_2026": row["matched_gap_jan_oct_2026"],
                "shared_completed_n_excluding_inter_island": row["shared_completed_n"],
            }
            for row in without
            if row["carrier"] in carriers
        ],
    }


def build_national(con: Con) -> schemas.NationalFile:
    """Carrier rankings, year-over-year changes and fair comparisons."""
    metadata = _metadata(
        con,
        carrier_groups="Hawaiian (HA) is combined with Alaska as AS+HA, except in 'monthly'.",
        yoy=(
            f"January-October {Y1} against January-October {Y2}. Changes are null for carriers "
            "with status 'partial', such as Spirit."
        ),
        matched={
            "cell": "Same directional route, month and scheduled departure window.",
            "method": (
                "In cells shared with at least one other carrier, self_competed_rate is the "
                "carrier's late rate and competitors_competed_rate is everyone else's, both "
                "weighted by the carrier's own completed flights. matched_gap is self minus "
                "competitors; negative is better."
            ),
            "windows": (
                "matched_gap covers every month in data_window, so 12 months of 2025 and "
                "January-October 2026. Compare years only with the matched_gap_jan_oct columns."
            ),
            "inter_island": inter_island_note(con),
            "coverage_pct": "Share (0-100) of the carrier's completed flights in shared cells.",
            "limits": [
                "Covers only routes with competition. Below "
                f"{config.MATCHED_MIN_COVERAGE_PCT:.0f}% coverage a carrier is not ranked.",
                "Carriers face different competitors, so ranks are approximate; head_to_head "
                "compares two carriers directly.",
                "Do not add matched_gap to a national rate: they describe different flights.",
                "These are descriptive differences, not proof of cause.",
                "In the operating view, 'competitors' includes regional partners of the same "
                "brand.",
            ],
        },
        head_to_head={
            "weight": (
                "Each shared cell is weighted by the smaller of the two carriers' completed "
                "flights, LEAST(n_a, n_b), and that weight is applied to both carriers."
            ),
            "gap": "rate_a minus rate_b; negative means carrier_a is better.",
            "windows": "gap and national_gap cover every month in data_window; gap_jan_oct_2025 "
            "and gap_jan_oct_2026 cover January-October only.",
            "routes_won": "Directional routes where a carrier's matched late rate is lower.",
            "stable_reversal": (
                "The national and matched comparisons disagree overall and in both "
                f"January-October windows, each by {100 * config.REVERSAL_MIN_GAP:.1f}+ points, on "
                f"at least {config.REVERSAL_MIN_ROUTES} routes and {config.REVERSAL_MIN_FLIGHTS} "
                "matched flights."
            ),
        },
        head_to_head_windows={
            "scope": "Marketing carriers only, with the same method as head_to_head.",
            "window": (
                f"Months covered by the row: {', '.join(PAIR_WINDOWS)}. Compare years with the "
                "two Jan-Oct windows only. A window with no shared flights has no row."
            ),
            "overall_gap": (
                "carrier_a minus carrier_b over all their flights in that window: national, or "
                "all departures from the airport in airport_head_to_head."
            ),
            "stable_reversal": (
                "One flag per pair, repeated on each of its rows. It checks all months and both "
                "Jan-Oct windows together, so it does not describe a single row's window."
            ),
            "airport_minimum": (
                f"Departures from Top {config.TOP_AIRPORTS_LIMIT} airports, for pairs with at "
                f"least {config.REVERSAL_MIN_ROUTES} shared routes and "
                f"{config.AIRPORT_PAIR_MIN_FLIGHTS} matched flights over all months. Hundreds of "
                "pairs are compared, so a few reversals can arise by chance."
            ),
        },
        rounding="Gaps and changes are calculated before rounding.",
        structural_breaks=_dump(config.STRUCTURAL_BREAKS),
        aircraft_chain_exclusions=_dump(config.AIRCRAFT_CHAIN_EXCLUSIONS),
        caveats=_dump(config.CAVEATS),
    )
    marketing = _carrier_view(con, "marketing")
    windows, airports = head_to_head_windows(con), airport_head_to_head(con)
    return schemas.NationalFile(
        metadata=metadata,
        totals=national_totals(con),
        marketing=marketing,
        operating=_carrier_view(con, "operating"),
        head_to_head_windows=windows,
        airport_head_to_head=airports,
    )


# --- routes/<IATA>.json ---
def build_routes(con: Con) -> dict[str, schemas.RouteFile]:
    """One file per Top 50 origin, keyed by its current code."""

    def by_origin(model: type[TableT], keys: str, measures: str) -> dict[int, TableT]:
        return _fetch_by_key(
            con,
            model,
            f"""SELECT origin_id, {keys}, {measures} FROM base
            WHERE origin_id IN (SELECT airport_id FROM top_airports)
            GROUP BY ALL ORDER BY ALL""",
        )

    full = f"{COUNTS_SQL}, {RATES_SQL}, {PERCENTILES_SQL}, {CAUSES_SQL}"
    counts = f"{COUNTS_SQL}, {RATES_SQL}"
    route = "dest_id, marketing AS carrier"
    tables: dict[str, dict[int, Any]] = {
        "destinations": _fetch_by_key(
            con,
            schemas.Destinations,
            """SELECT origin_id, dest_id, iata, ARRAY_TO_STRING(aliases, ',') AS aliases,
                municipality, MAX(distance) AS distance, COUNT(*) AS n
            FROM base JOIN labels ON airport_id = dest_id
            WHERE origin_id IN (SELECT airport_id FROM top_airports)
            GROUP BY ALL ORDER BY origin_id, n DESC, dest_id""",
        ),
        "carriers": by_origin(schemas.RouteCarriers, route, full),
        "operating_carriers": by_origin(
            schemas.RouteOperators,
            f"{route}, operating AS operating_carrier",
            f"""COUNT(*) AS n, {_N_COMPLETED} AS completed_n, {_LOW_SAMPLE},
            {_DELAY_RATE} AS delay_15_rate, {_CANCEL_RATE} AS cancel_rate,
            COUNT(*) FILTER (diverted) AS diverted_n""",
        ),
        "seasons": by_origin(schemas.RouteSeasons, f"{route}, season", full),
        "months": by_origin(schemas.RouteMonths, f"{route}, year_month", counts),
        "windows": by_origin(schemas.RouteWindows, f"{route}, dep_window", counts),
        "heatmap": by_origin(schemas.RouteHeatmap, "dest_id, weekday, dep_window", HEAT_SQL),
        "origin_heatmap": by_origin(schemas.OriginHeatmap, "weekday, hour", HEAT_SQL),
    }
    window = _window(con)
    period = f"All {window['months']} months, {window['first_month']} to {window['last_month']}"
    windows = {w.name: f"{w.start // 60:02d}:00-{w.end // 60:02d}:00" for w in config.DEP_WINDOWS}
    metadata = {
        "schema_version": 1,
        "data_window": window,
        "definitions": "See airports.json metadata.",
        "carrier": "Marketing airline; Hawaiian and Alaska are combined as AS+HA.",
        "dep_windows": windows,
        "weekday": "1 = Monday, by scheduled flight date.",
        "aggregation": {
            "heatmap": f"{period} combined, all carriers.",
            "origin_heatmap": f"{period} combined, all carriers and destinations.",
            "carriers": period,
            "seasons": f"{period}; the same season in different years is combined.",
        },
    }
    result = con.execute(
        "SELECT airport_id, iata, aliases, departures FROM top_airports ORDER BY volume_rank"
    )
    return {
        iata: schemas.RouteFile(
            metadata=metadata,
            airport_id=airport_id,
            iata=iata,
            aliases=aliases,
            departures_n=departures,
            **{name: table[airport_id] for name, table in tables.items()},
        )
        for airport_id, iata, aliases, departures in result.fetchall()
    }


# --- domino_chains.json ---
def _arrival_ts(dep_ts: str, minute: str, next_day: str) -> str:
    """SQL for the local arrival time that follows a departure (see ``create_aircraft_days``)."""
    return f"""CAST(CAST({dep_ts} AS DATE) AS TIMESTAMP) + TO_MINUTES({minute}
                + CASE WHEN {next_day}
                    OR {minute} < HOUR({dep_ts}) * 60 + MINUTE({dep_ts}) - 60
                    THEN 1440 ELSE 0 END)"""


def create_aircraft_days(con: Con) -> None:
    """Rebuild each aircraft's day in local time and mark what breaks it.

    Departure time is the scheduled time plus the delay, which carries a late-evening flight past
    midnight. Arrival then uses the arrival clock: it is the next day for ``2400``, or when it
    reads more than an hour before departure (short westbound flights can read slightly earlier).
    Ground time compares two clocks at the same airport, so time zones cancel out. The planned
    turn is built the same way from the scheduled clocks: a negative one means the aircraft was
    swapped onto a flight it was never scheduled to reach.

    A plane cannot pass on more delay than it arrived with, so late-aircraft minutes above the
    previous arrival delay (or any on the first leg) belong to another plane.
    """
    excluded = " OR ".join(
        f"(operating_airline = '{w.operating_airline}' "
        f"AND flight_date BETWEEN DATE '{w.start}' AND DATE '{w.end}')"
        for w in config.AIRCRAFT_CHAIN_EXCLUSIONS
    )
    dst = ", ".join(f"DATE '{day}'" for day in config.DST_TRANSITION_DATES)
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE legs AS
        WITH source AS (
            SELECT flight_date, year_month, tail_number, operating_airline,
                origin_airport_id AS origin_id, dest_airport_id AS dest_id, origin, dest,
                crs_dep_minute, crs_arr_minute, crs_arr_next_day,
                dep_minute, arr_minute, arr_next_day,
                dep_delay, arr_delay, late_aircraft_delay,
                cancelled OR diverted OR dep_delay IS NULL OR arr_minute IS NULL AS unusable,
                CAST(flight_date AS TIMESTAMP) + TO_MINUTES(crs_dep_minute
                    + CASE WHEN crs_dep_next_day THEN 1440 ELSE 0 END) AS crs_dep_ts,
                crs_dep_ts + TO_MINUTES(dep_delay) AS dep_ts
            FROM flights WHERE tail_number IS NOT NULL AND NOT ({excluded})
        ), arrived AS (
            SELECT *, {_arrival_ts("dep_ts", "arr_minute", "arr_next_day")} AS arr_ts,
                {_arrival_ts("crs_dep_ts", "crs_arr_minute", "crs_arr_next_day")} AS crs_arr_ts,
                HOUR(dep_ts) * 60 + MINUTE(dep_ts) <> dep_minute AS clock_mismatch
            FROM source
        )
        SELECT *, DATE_DIFF('minute', LAG(arr_ts) OVER day, dep_ts) AS ground_minutes,
            DATE_DIFF('minute', LAG(crs_arr_ts) OVER day, crs_dep_ts) AS sched_ground_minutes,
            LAG(dest_id) OVER day <> origin_id AS broken,
            COALESCE(late_aircraft_delay, 0)
                > GREATEST(0, COALESCE(LAG(arr_delay) OVER day, 0)) AS excess_late_aircraft,
            CAST(ROW_NUMBER() OVER day AS INTEGER) AS leg
        FROM arrived
        WINDOW day AS (PARTITION BY flight_date, tail_number ORDER BY dep_ts, crs_dep_minute)"""
    )
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE aircraft_days AS
        SELECT flight_date, tail_number, ANY_VALUE(year_month) AS year_month,
            MIN(operating_airline) AS operating_airline, COUNT(*) AS legs,
            COUNT(DISTINCT operating_airline) > 1 AS mixed_operator,
            BOOL_OR(unusable) AS has_unusable_leg,
            COALESCE(BOOL_OR(broken), FALSE) AS broken,
            COALESCE(BOOL_OR(ground_minutes < 0 AND NOT broken), FALSE) AS negative_ground,
            COALESCE(BOOL_OR(clock_mismatch), FALSE) AS clock_mismatch,
            COALESCE(BOOL_OR(sched_ground_minutes < {config.CHAIN_MIN_SCHED_GROUND_MINUTES}
                AND NOT broken), FALSE) AS short_sched_ground,
            BOOL_OR(excess_late_aircraft AND NOT COALESCE(broken, FALSE)) AS excess_late_aircraft,
            MIN(ground_minutes) AS min_ground, MIN(sched_ground_minutes) AS min_sched_ground,
            BOOL_OR(flight_date IN ({dst}) OR CAST(dep_ts AS DATE) IN ({dst})
                OR CAST(arr_ts AS DATE) IN ({dst})) AS touches_dst,
            BOOL_OR(o.iso_country IN ({_in_list(config.DATE_LINE_ISO_COUNTRIES)})
                OR d.iso_country IN ({_in_list(config.DATE_LINE_ISO_COUNTRIES)}))
                AS touches_date_line,
            ARG_MIN(crs_dep_minute, leg) AS first_dep_minute,
            LIST(arr_delay ORDER BY leg) AS arr_delays,
            LIST(COALESCE(late_aircraft_delay, 0) ORDER BY leg) AS late_aircraft
        FROM legs LEFT JOIN labels AS o ON o.airport_id = origin_id
        LEFT JOIN labels AS d ON d.airport_id = dest_id
        GROUP BY flight_date, tail_number"""
    )


# Lists are 1-based: x[2:] is every leg after the first, x[:-2] every leg but the last.
_STEPS = "LIST_TRANSFORM(RANGE(2, LEN(arr_delays) + 1), lambda i: arr_delays[i] - arr_delays[i-1])"
_USABLE_DAY = f"""NOT mixed_operator AND NOT has_unusable_leg AND NOT broken AND NOT clock_mismatch
    AND NOT COALESCE(touches_dst, FALSE) AND NOT COALESCE(touches_date_line, FALSE)
    AND legs BETWEEN {config.CHAIN_LEGS[0]} AND {config.CHAIN_LEGS[1]}
    AND min_ground >= {config.CHAIN_MIN_GROUND_MINUTES}
    AND min_sched_ground >= {config.CHAIN_MIN_SCHED_GROUND_MINUTES}
    AND NOT excess_late_aircraft
    AND first_dep_minute BETWEEN 240 AND {config.CHAIN_LATEST_START_MINUTE - 1}"""

CHAIN_RULES = {
    "snowball": (
        config.SNOWBALL_CHAINS,
        f"""arr_delays[1] BETWEEN 15 AND 45 AND LIST_MIN({_STEPS}) > 0
            AND LIST_MAX({_STEPS}) <= {config.CHAIN_MAX_STEP_MINUTES}
            AND LIST_MIN(late_aircraft[2:]) > 0
            AND arr_delays[-1] >= GREATEST({config.SNOWBALL_MIN_FINAL_DELAY}, 2 * arr_delays[1])""",
        # The delay best explained by the aircraft arriving late, then the largest final delay.
        "ROUND(LIST_SUM(late_aircraft[2:]) / LIST_SUM(arr_delays[2:]), 2) DESC, "
        "arr_delays[-1] DESC",
    ),
    "recovery": (
        config.RECOVERY_CHAINS,
        f"""arr_delays[1] BETWEEN 45 AND 180 AND LIST_MAX({_STEPS}) < 0
            AND arr_delays[-1] <= 0""",
        "arr_delays[1] DESC",
    ),
}


def select_chains(con: Con) -> list[tuple[str, Any, str]]:
    """Pick example days by fixed rules, at most one per airline and kind."""
    chosen: list[tuple[str, Any, str]] = []
    for kind, (limit, rule, order) in CHAIN_RULES.items():
        rows = con.execute(
            f"""WITH ranked AS (
                SELECT flight_date, tail_number, ROW_NUMBER() OVER (
                        PARTITION BY operating_airline ORDER BY {order}, flight_date, tail_number
                    ) AS pick, ROW_NUMBER() OVER (ORDER BY {order}, flight_date, tail_number) AS r
                FROM aircraft_days WHERE {_USABLE_DAY} AND {rule}
            ) SELECT flight_date, tail_number FROM ranked WHERE pick = 1 ORDER BY r LIMIT {limit}"""
        ).fetchall()
        chosen += [(kind, day, tail) for day, tail in rows]
    return chosen


def _clock(minute: int) -> str:
    return f"{minute // 60:02d}:{minute % 60:02d}"


def _load_chain(con: Con, number: int, kind: str, day: object, tail: str) -> schemas.Chain:
    rows = con.execute(
        """SELECT leg, origin, dest, crs_dep_minute, crs_arr_minute, dep_minute, arr_minute,
            dep_delay, arr_delay, COALESCE(late_aircraft_delay, 0), sched_ground_minutes,
            ground_minutes, operating_airline, year_month, DAYNAME(flight_date)
        FROM legs WHERE flight_date = ? AND tail_number = ? ORDER BY leg""",
        [day, tail],
    ).fetchall()
    return schemas.Chain(
        id=f"CHAIN-{number:02d}",
        kind=kind,
        operating_carrier=rows[0][12],
        year_month=rows[0][13],
        weekday=rows[0][14],
        legs=[
            schemas.ChainLeg(
                leg=row[0],
                origin=row[1],
                dest=row[2],
                crs_dep=_clock(row[3]),
                crs_arr=_clock(row[4]),
                actual_dep=_clock(row[5]),
                actual_arr=_clock(row[6]),
                dep_delay=row[7],
                arr_delay=row[8],
                late_aircraft_delay=row[9],
                sched_ground_minutes_before=row[10],
                ground_minutes_before=row[11],
            )
            for row in rows
        ],
    )


def build_domino(con: Con) -> schemas.DominoFile:
    """Late-aircraft curves by hour, and example aircraft days."""
    curve = f"""hour, COUNT(*) AS n, {_N_COMPLETED} AS completed_n, {_LOW_SAMPLE},
        {_DELAY_RATE} AS delay_15_rate,
        {_ratio("SUM(late_aircraft_min) FILTER (has_causes)", _ALL_CAUSES)}
            AS late_aircraft_min_share,
        ROUND(AVG(COALESCE(late_aircraft_min, 0)) FILTER (completed AND NOT causes_missing), 1)
            AS avg_late_aircraft_delay"""
    create_aircraft_days(con)
    result = con.execute(
        f"""SELECT COUNT(*) AS aircraft_days,
            COUNT(*) FILTER (NOT has_unusable_leg) AS fully_operated_days,
            COUNT(*) FILTER (broken AND NOT has_unusable_leg) AS dropped_route_not_continuous,
            COUNT(*) FILTER (negative_ground AND NOT has_unusable_leg)
                AS dropped_negative_ground_time,
            COUNT(*) FILTER (short_sched_ground AND NOT has_unusable_leg)
                AS dropped_short_scheduled_turn,
            COUNT(*) FILTER (excess_late_aircraft AND NOT has_unusable_leg)
                AS dropped_excess_late_aircraft,
            COUNT(*) FILTER (clock_mismatch) AS dropped_clock_mismatch,
            COUNT(*) FILTER (touches_dst) AS dropped_dst_date,
            COUNT(*) FILTER (touches_date_line) AS dropped_date_line,
            COUNT(*) FILTER (has_unusable_leg) AS dropped_cancelled_or_diverted_leg,
            COUNT(*) FILTER ({_USABLE_DAY}) AS eligible_days,
            {", ".join(
                f"COUNT(*) FILTER ({_USABLE_DAY} AND {rule}) AS {kind}_candidates"
                for kind, (_, rule, _) in CHAIN_RULES.items()
            )}
        FROM aircraft_days"""
    )  # fmt: skip
    names = [item[0] for item in result.description]
    counts = dict(zip(names, result.fetchall()[0], strict=True))
    chains = [
        _load_chain(con, number, *choice) for number, choice in enumerate(select_chains(con), 1)
    ]
    metadata = _metadata(
        con,
        curve_definitions={
            "late_aircraft_min_share": "Late-aircraft share of all reported cause minutes.",
            "avg_late_aircraft_delay": (
                "Late-aircraft minutes per completed flight. BTS reports causes only for flights "
                "15+ minutes late, so other flights count as 0."
            ),
        },
        chain_rules={
            "ground_time": "Next departure minus last arrival, both on that airport's clock.",
            "legs": f"{config.CHAIN_LEGS[0]}-{config.CHAIN_LEGS[1]} legs by one operator, none "
            "cancelled or diverted, each leaving from the last arrival airport.",
            "minimum_ground_minutes": config.CHAIN_MIN_GROUND_MINUTES,
            "minimum_scheduled_ground_minutes": config.CHAIN_MIN_SCHED_GROUND_MINUTES,
            "scheduled_ground_time": "Scheduled departure minus the last scheduled arrival, both "
            "on that airport's clock. Days with a turn scheduled under "
            f"{config.CHAIN_MIN_SCHED_GROUND_MINUTES} minutes are left out to avoid aircraft "
            "swaps: the plane was moved to a flight it was not scheduled to operate.",
            "late_aircraft": "Late-aircraft minutes never exceed the previous leg's arrival delay "
            "(0 if it was on time or early), and the first leg has none. More than that must have "
            "come from another plane.",
            "snowball": "Starts before 10:00, lands 15-45 minutes late, then every later leg is "
            f"later than the one before, by at most {config.CHAIN_MAX_STEP_MINUTES} minutes, and "
            "reports late-aircraft minutes. The last is at least "
            f"{config.SNOWBALL_MIN_FINAL_DELAY} minutes late and double the first.",
            "recovery": "Starts before 10:00, lands 45-180 minutes late, then every later leg "
            "improves until the last lands on time.",
            "selection": "Fixed rules and sort order, at most one per airline and kind. "
            "These are clear examples, not typical days.",
            "dst_dates_skipped": [str(day) for day in config.DST_TRANSITION_DATES],
        },
        chain_counts=counts,
        chain_counts_note=(
            "A day can be dropped for more than one reason. Continuity and ground time are counted "
            "only within fully_operated_days, where no leg was cancelled or diverted. Flights in "
            "aircraft_chain_exclusions are left out of every count."
        ),
        aircraft_chain_exclusions=_dump(config.AIRCRAFT_CHAIN_EXCLUSIONS),
        privacy=(
            "Tail numbers and exact dates are left out. Routes and times are real public data, so "
            "a flight could still be looked up."
        ),
    )
    return schemas.DominoFile(
        metadata=metadata,
        hourly_curve=_fetch(
            con,
            schemas.HourlyCurve,
            f"SELECT {curve} FROM base GROUP BY hour ORDER BY hour",
        ),
        hub_curves=_fetch(
            con,
            schemas.HubCurves,
            f"""SELECT airport_id, iata, {curve}
            FROM base JOIN top_airports ON airport_id = origin_id
            WHERE volume_rank <= {config.HUB_CURVE_COUNT}
            GROUP BY volume_rank, airport_id, iata, hour ORDER BY volume_rank, hour""",
        ),
        chains=chains,
    )


# --- padding_trends.json ---
def create_schedule_rows(con: Con) -> None:
    """Completed January-October flights with a plausible schedule.

    Route medians use every month, so the filter does not depend on the comparison window.
    """
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE route_medians AS
        SELECT origin_id, dest_id, COUNT(*) AS usable_n,
            CASE WHEN COUNT(*) >= {config.MIN_SAMPLE_SIZE} THEN MEDIAN(crs_elapsed_time) END
                AS route_median
        FROM base WHERE is_plausible_schedule(crs_elapsed_time, distance, NULL)
        GROUP BY origin_id, dest_id"""
    )
    con.execute(
        """CREATE OR REPLACE TEMP TABLE schedule_rows AS
        SELECT origin_id, dest_id, marketing AS carrier, operating AS operating_carrier,
            yoy_year, month_number, year_month,
            crs_elapsed_time AS sched, actual_elapsed_time AS actual
        FROM base LEFT JOIN route_medians USING (origin_id, dest_id)
        WHERE is_plausible_schedule(crs_elapsed_time, distance, route_median)
            AND completed AND actual_elapsed_time > 0 AND yoy_year IS NOT NULL"""
    )


def _padding_sql(alias: str = "") -> str:
    """Yearly averages and changes; padding is scheduled minus actual time."""

    def mean(column: str, year: int) -> str:
        return f"AVG({alias}{column}) FILTER ({alias}yoy_year = {year})"

    sched = f"{mean('sched', Y2)} - {mean('sched', Y1)}"
    actual = f"{mean('actual', Y2)} - {mean('actual', Y1)}"
    return f"""COUNT(*) FILTER ({alias}yoy_year = {Y1}) AS n_2025,
        COUNT(*) FILTER ({alias}yoy_year = {Y2}) AS n_2026,
        ROUND({mean("sched", Y1)}, 1) AS sched_2025, ROUND({mean("sched", Y2)}, 1) AS sched_2026,
        ROUND({sched}, 1) AS sched_change,
        ROUND({mean("actual", Y1)}, 1) AS actual_2025,
        ROUND({mean("actual", Y2)}, 1) AS actual_2026,
        ROUND({actual}, 1) AS actual_change,
        ROUND(({sched}) - ({actual}), 1) AS padding_change"""


def _matched_changes(keys: str, out: str) -> str:
    """Change per ``out`` group, comparing like with like on ``keys`` plus calendar month."""
    return f"""SELECT {out}, SUM(w) AS w, SUM(w * (s2 - s1)) / SUM(w) AS sched_change,
            SUM(w * (a2 - a1)) / SUM(w) AS actual_change
        FROM (
            SELECT {keys}, LEAST(COUNT(*) FILTER (yoy_year = {Y1}),
                    COUNT(*) FILTER (yoy_year = {Y2})) AS w,
                AVG(sched) FILTER (yoy_year = {Y1}) AS s1,
                AVG(sched) FILTER (yoy_year = {Y2}) AS s2,
                AVG(actual) FILTER (yoy_year = {Y1}) AS a1,
                AVG(actual) FILTER (yoy_year = {Y2}) AS a2
            FROM schedule_rows GROUP BY {keys}, month_number
        ) WHERE w > 0 GROUP BY {out}"""


def build_padding(con: Con) -> schemas.PaddingFile:
    """Changes in scheduled and actual flight time between the two years."""
    create_schedule_rows(con)
    route = "origin_id, dest_id"
    con.execute(
        f"""CREATE OR REPLACE TEMP TABLE padding_routes AS
        WITH r AS (
            SELECT {route}, {_padding_sql()} FROM schedule_rows GROUP BY {route}
            HAVING n_2025 >= {config.PADDING_MIN_FLIGHTS}
                AND n_2026 >= {config.PADDING_MIN_FLIGHTS}
        ), m AS ({_matched_changes(f"{route}, carrier, operating_carrier", route)})
        SELECT r.*, COALESCE(m.w, 0) AS same_operator_n,
            ROUND(m.sched_change, 1) AS same_operator_sched_change,
            ROUND(m.actual_change, 1) AS same_operator_actual_change
        FROM r LEFT JOIN m USING ({route})"""
    )
    months = config.YOY_MONTHS[1] - config.YOY_MONTHS[0] + 1
    metadata = _metadata(
        con,
        window=f"January-October {Y1} against January-October {Y2}.",
        flights="Completed flights with a plausible schedule and a recorded actual time.",
        schedule_filter={
            "max_minutes": config.CRS_ELAPSED_MAX_MINUTES,
            "max_implied_mph": config.CRS_IMPLIED_MPH_MAX,
            "max_ratio_to_route_median": config.CRS_ROUTE_MEDIAN_MAX_RATIO,
            "route_median_min_flights": config.MIN_SAMPLE_SIZE,
        },
        padding_change="Change in scheduled time minus change in actual time, in minutes.",
        route_minimum=f"{config.PADDING_MIN_FLIGHTS} usable flights in each year's window.",
        same_operator=(
            "The same comparison within each marketing carrier, operating carrier and calendar "
            "month, weighted by the smaller year. If it differs from sched_change, a changing mix "
            "of airlines explains part of the shift."
        ),
        matched="Carrier changes on the same route and calendar month, weighted the same way.",
        limits=[
            "Aircraft type and time of day also affect flight time and are not matched.",
            "A longer schedule does not by itself show why an airline changed it.",
        ],
        rounding="Changes are calculated before rounding.",
    )
    return schemas.PaddingFile(
        metadata=metadata,
        routes=_fetch(con, schemas.PaddingRoutes, f"SELECT * FROM padding_routes ORDER BY {route}"),
        top_route_carriers=_fetch(
            con,
            schemas.PaddingRouteCarriers,
            f"""WITH ranked AS (
                SELECT {route}, sched_change,
                    ROW_NUMBER() OVER (ORDER BY sched_change DESC, {route}) AS up,
                    ROW_NUMBER() OVER (ORDER BY sched_change, {route}) AS down
                FROM padding_routes
            )
            SELECT s.origin_id, s.dest_id, s.carrier, s.operating_carrier,
                COUNT(*) FILTER (s.yoy_year = {Y1}) < {config.MIN_SAMPLE_SIZE}
                    OR COUNT(*) FILTER (s.yoy_year = {Y2}) < {config.MIN_SAMPLE_SIZE}
                    AS low_sample,
                {_padding_sql("s.")}
            FROM schedule_rows AS s JOIN ranked AS r USING ({route})
            WHERE up <= {config.PADDING_TOP_ROUTES} OR down <= {config.PADDING_TOP_ROUTES}
            GROUP BY s.origin_id, s.dest_id, s.carrier, s.operating_carrier, r.up
            ORDER BY r.up, n_2025 + n_2026 DESC, s.carrier, s.operating_carrier""",
        ),
        carriers=_fetch(
            con,
            schemas.PaddingCarriers,
            f"""WITH c AS (
                SELECT carrier, CASE WHEN COUNT(DISTINCT year_month) = {2 * months}
                        THEN 'complete' ELSE 'partial' END AS status, {_padding_sql()}
                FROM schedule_rows GROUP BY carrier
            ), m AS ({_matched_changes(f"{route}, carrier", "carrier")})
            SELECT c.* REPLACE (
                    CASE WHEN status = 'complete' THEN c.sched_change END AS sched_change,
                    CASE WHEN status = 'complete' THEN c.actual_change END AS actual_change,
                    CASE WHEN status = 'complete' THEN c.padding_change END AS padding_change),
                COALESCE(m.w, 0) AS matched_weight_n,
                ROUND(m.sched_change, 1) AS matched_sched_change,
                ROUND(m.actual_change, 1) AS matched_actual_change
            FROM c LEFT JOIN m USING (carrier) ORDER BY carrier""",
        ),
    )


# --- Assembly ---
def build_all(con: Con) -> dict[str, BaseModel]:
    """Build every export, keyed by its path below the output folder."""
    prepare(con)
    files: dict[str, BaseModel] = {
        "airports.json": build_airports(con),
        "national_rankings.json": build_national(con),
        "domino_chains.json": build_domino(con),
        "padding_trends.json": build_padding(con),
    }
    files |= {f"routes/{iata}.json": route for iata, route in build_routes(con).items()}
    return files


@dataclass(frozen=True)
class Check:
    """One reconciliation result."""

    name: str
    expected: object
    actual: object

    @property
    def ok(self) -> bool:
        """Whether the two sides agree."""
        return self.expected == self.actual


def _total(table: schemas.Table, column: str) -> int:
    index = table.columns.index(column)
    return sum(row[index] for row in table.rows)


def _bad_share_rows(table: schemas.Table) -> int:
    """Rows whose five cause shares do not sum to 1, or are present when they should not be."""
    bad = 0
    for row in table.records():
        shares = [row[name] for name in schemas.CAUSE_SHARES]
        if row["delayed_15_n"] > row["causes_missing_n"]:
            bad += None in shares or abs(sum(shares) - 1) > 0.001
        else:
            bad += shares != [None] * len(shares)
    return bad


def published_tails(con: Con, models: Iterable[BaseModel]) -> list[str]:
    """Known tail numbers that appear anywhere in these exports; must be empty."""
    tails = con.execute("SELECT DISTINCT tail_number FROM flights WHERE tail_number IS NOT NULL")
    known = {row[0] for row in tails.fetchall()}
    words = (re.findall(r"[A-Za-z0-9]+", encode(model).decode()) for model in models)
    return sorted({word for found in words for word in found if word in known})


def _window_mismatches(national: schemas.NationalFile) -> list[tuple[str, str, str]]:
    """Rows of ``head_to_head_windows`` that differ from the wide ``head_to_head`` table."""
    wide = {(r["carrier_a"], r["carrier_b"]): r for r in national.marketing.head_to_head.records()}
    same = {ALL_MONTHS: "gap", JAN_OCT_1: "gap_jan_oct_2025", JAN_OCT_2: "gap_jan_oct_2026"}
    wrong = []
    for row in national.head_to_head_windows.records():
        other = wide[row["carrier_a"], row["carrier_b"]]
        ok = row["stable_reversal"] == other["stable_reversal"]
        if row["window"] in same:
            ok &= row["gap"] == other[same[row["window"]]]
        if row["window"] == ALL_MONTHS:
            ok &= row["overall_gap"] == other["national_gap"] and all(
                row[name] == other[name]
                for name in ("routes_shared", "routes_won_a", "routes_won_b", "matched_weight_n")
            )
        if not ok:
            wrong.append((row["window"], row["carrier_a"], row["carrier_b"]))
    return wrong


def reconcile(con: Con, files: dict[str, BaseModel]) -> list[Check]:
    """Check the exports against the stored flights table and against each other."""
    [(flights, late, missing, late_minutes)] = con.execute(
        """SELECT COUNT(*), COUNT(*) FILTER (is_delay_15), COUNT(*) FILTER (causes_missing),
            COALESCE(SUM(arr_delay) FILTER (is_delay_15 AND NOT causes_missing), 0) FROM flights"""
    ).fetchall()
    departures = dict(
        con.execute(
            """SELECT origin_airport_id, COUNT(*) FROM flights
            GROUP BY origin_airport_id"""
        ).fetchall()
    )
    checks: list[Check] = []
    national = files["national_rankings.json"]
    assert isinstance(national, schemas.NationalFile)
    checks.append(Check("national totals: flights", flights, national.totals["n"]))
    for name in ("marketing", "operating"):
        view: schemas.CarrierView = getattr(national, name)
        checks += [
            Check(f"{name} overall: flights", flights, _total(view.overall, "n")),
            Check(f"{name} overall: late", late, _total(view.overall, "delayed_15_n")),
            Check(
                f"{name} overall: causes_missing", missing, _total(view.overall, "causes_missing_n")
            ),
            Check(
                f"{name} overall: cause minutes = late minutes",
                late_minutes,
                _total(view.overall, "cause_minutes"),
            ),
            Check(f"{name} overall: bad cause shares", 0, _bad_share_rows(view.overall)),
            Check(f"{name} monthly: flights", flights, _total(view.monthly, "n")),
            Check(f"{name} monthly: late", late, _total(view.monthly, "delayed_15_n")),
        ]
        groups = {frozenset((r["carrier_a"], r["carrier_b"])) for r in view.head_to_head.records()}
        raw = [pair for pair in groups if pair & set(config.CARRIER_GROUPS)]
        checks.append(Check(f"{name} head-to-head: ungrouped AS or HA", [], raw))

    checks.append(Check("head-to-head windows: match head_to_head", [],
                        _window_mismatches(national)))  # fmt: skip

    airports = files["airports.json"]
    assert isinstance(airports, schemas.AirportsFile)
    wrong = [a.iata for a in airports.airports if departures[a.airport_id] != a.departures_n]
    checks.append(Check("airports: departures", [], wrong))

    routes = [model for model in files.values() if isinstance(model, schemas.RouteFile)]
    tables = ("destinations", "carriers", "operating_carriers", "seasons", "months", "windows",
              "heatmap", "origin_heatmap")  # fmt: skip
    for name in tables:
        wrong = [
            r.iata for r in routes if _total(getattr(r, name), "n") != departures[r.airport_id]
        ]
        checks.append(Check(f"routes {name}: flights per airport", [], wrong))
    for name in ("carriers", "seasons"):
        bad = sum(_bad_share_rows(getattr(r, name)) for r in routes)
        checks.append(Check(f"routes {name}: bad cause shares", 0, bad))
    for column in ("delayed_15_n", "causes_missing_n", "cause_minutes"):
        wrong = [r.iata for r in routes if _total(r.carriers, column) != _total(r.seasons, column)]
        checks.append(Check(f"routes: {column} agrees, carriers and seasons", [], wrong))

    [(curve_flights,)] = con.execute(
        "SELECT COUNT(*) FROM flights WHERE crs_dep_minute IS NOT NULL"
    ).fetchall()
    domino = files["domino_chains.json"]
    assert isinstance(domino, schemas.DominoFile)
    checks.append(Check("hourly curve: flights", curve_flights, _total(domino.hourly_curve, "n")))
    leaked = published_tails(con, files.values())
    checks.append(Check("all files: tail numbers published", [], leaked))
    return checks


def encode(model: BaseModel) -> bytes:
    """The exact bytes written for a file."""
    data = model.model_dump(mode="python")
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


@dataclass(frozen=True)
class FileSize:
    """Size of one export."""

    path: str
    size: int
    gzip_size: int


def _foreign_files(out_dir: Path) -> list[str]:
    """Files in ``out_dir`` that no export build could have written."""
    if not out_dir.exists():
        return []
    paths = (p.relative_to(out_dir).as_posix() for p in out_dir.rglob("*") if not p.is_dir())
    return sorted(p for p in paths if not _EXPORT_PATH.fullmatch(p))


def _check_sizes(encoded: dict[str, bytes]) -> None:
    large = [path for path, data in encoded.items() if len(data) > config.MAX_EXPORT_FILE_BYTES]
    if large:
        raise ExportError(f"over {config.MAX_EXPORT_FILE_BYTES} bytes: {', '.join(large)}")


def write_file(model: BaseModel, path: Path) -> FileSize:
    """Write one export atomically beside the others."""
    data = encode(model)
    _check_sizes({path.name: data})
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=path.parent.resolve().parent, prefix=".exports-") as temp:
        part = Path(temp, path.name)
        part.write_bytes(data)
        part.replace(path)
    return FileSize(path.name, len(data), len(gzip.compress(data)))


def write_all(files: dict[str, BaseModel], out_dir: Path) -> list[FileSize]:
    """Replace ``out_dir`` with exactly these files, leaving nothing from an earlier build.

    The new folder is written in full next to the old one and then swapped in. A folder holding
    anything but exports is refused, because the swap would delete it. ``model_eval.json`` comes
    from ``train_models.py``, so an existing copy is carried over unchanged.
    """
    encoded = {path: encode(model) for path, model in files.items()}
    _check_sizes(encoded)
    out_dir = out_dir.resolve()
    foreign = _foreign_files(out_dir)
    if foreign:
        raise ExportError(f"{out_dir} holds files that are not exports: {', '.join(foreign[:5])}")

    out_dir.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out_dir.parent, prefix=".exports-") as temp:
        new, old = Path(temp, "new"), Path(temp, "old")
        for path, data in encoded.items():
            target = new / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
        kept = out_dir / config.MODEL_EVAL_NAME
        if kept.exists() and config.MODEL_EVAL_NAME not in encoded:
            (new / config.MODEL_EVAL_NAME).write_bytes(kept.read_bytes())
        if out_dir.exists():
            out_dir.rename(old)
        try:
            new.rename(out_dir)
        except OSError:
            if old.exists():
                old.rename(out_dir)
            raise
    return [FileSize(path, len(data), len(gzip.compress(data))) for path, data in encoded.items()]
