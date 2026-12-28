"""Load BTS Marketing Carrier ZIPs and OurAirports metadata into DuckDB and Parquet.

Usage: ``python -m flight_check.ingest --start 2025-01 --end 2025-01``
"""

from __future__ import annotations

import argparse
import csv
import logging
import sys
import zipfile
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path

import duckdb
import pyarrow as pa
import pyarrow.csv as pa_csv

from flight_check.cleaning import MACRO_SQL
from flight_check.config import (
    AIRPORTS_RELPATH,
    BTS_SUBDIR,
    DB_PATH,
    DOMESTIC_ISO_COUNTRIES,
    END_MONTH,
    HISTORICAL_IATA_ALIASES,
    PROCESSED_DIR,
    RAW_DIR,
    START_MONTH,
    Month,
    month_from_zip_name,
    month_range,
)

log = logging.getLogger(__name__)


class IngestError(Exception):
    """A source file cannot be loaded as is."""


class MissingColumnsError(IngestError):
    """A source file lacks expected columns."""


AIRPORT_COLUMNS = (
    "ident",
    "type",
    "name",
    "latitude_deg",
    "longitude_deg",
    "iso_country",
    "iso_region",
    "municipality",
    "scheduled_service",
    "iata_code",
)

_OUTCOME = "a.arr_del15, a.cancelled, a.diverted"

# (flights column, SQL type, expression over the raw text columns). NOT NULL makes gaps in key
# fields stop the load.
_TYPED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("flight_date", "DATE NOT NULL", 'bts_date("FlightDate")'),
    ("marketing_airline", "VARCHAR NOT NULL", 'bts_text("Marketing_Airline_Network")'),
    ("operating_airline", "VARCHAR NOT NULL", 'bts_text("Operating_Airline")'),
    ("tail_number", "VARCHAR", 'bts_text("Tail_Number")'),
    ("origin_airport_id", "INTEGER NOT NULL", "bts_int(\"OriginAirportID\", 'OriginAirportID')"),
    ("origin", "VARCHAR NOT NULL", 'UPPER(bts_text("Origin"))'),
    ("dest_airport_id", "INTEGER NOT NULL", "bts_int(\"DestAirportID\", 'DestAirportID')"),
    ("dest", "VARCHAR NOT NULL", 'UPPER(bts_text("Dest"))'),
    ("crs_dep_minute", "SMALLINT", "hhmm_minute(\"CRSDepTime\", 'CRSDepTime')"),
    ("crs_dep_next_day", "BOOLEAN", "hhmm_next_day(\"CRSDepTime\", 'CRSDepTime')"),
    ("dep_minute", "SMALLINT", "hhmm_minute(\"DepTime\", 'DepTime')"),
    ("dep_next_day", "BOOLEAN", "hhmm_next_day(\"DepTime\", 'DepTime')"),
    ("dep_delay", "INTEGER", "bts_int(\"DepDelay\", 'DepDelay')"),
    ("dep_time_blk", "VARCHAR", 'bts_text("DepTimeBlk")'),
    ("crs_arr_minute", "SMALLINT", "hhmm_minute(\"CRSArrTime\", 'CRSArrTime')"),
    ("crs_arr_next_day", "BOOLEAN", "hhmm_next_day(\"CRSArrTime\", 'CRSArrTime')"),
    ("arr_minute", "SMALLINT", "hhmm_minute(\"ArrTime\", 'ArrTime')"),
    ("arr_next_day", "BOOLEAN", "hhmm_next_day(\"ArrTime\", 'ArrTime')"),
    ("arr_delay_raw", "", "bts_int(\"ArrDelay\", 'ArrDelay')"),
    ("arr_del15", "", "bts_flag(\"ArrDel15\", 'ArrDel15')"),
    ("cancelled", "BOOLEAN NOT NULL", "bts_flag(\"Cancelled\", 'Cancelled')"),
    ("cancellation_code", "VARCHAR", 'bts_text("CancellationCode")'),
    ("diverted", "BOOLEAN NOT NULL", "bts_flag(\"Diverted\", 'Diverted')"),
    ("div_reached_dest", "BOOLEAN", "bts_flag(\"DivReachedDest\", 'DivReachedDest')"),
    ("div_arr_delay", "INTEGER", "bts_int(\"DivArrDelay\", 'DivArrDelay')"),
    ("duplicate_flag", "VARCHAR", 'UPPER(bts_text("Duplicate"))'),
    ("crs_elapsed_time", "INTEGER", "bts_int(\"CRSElapsedTime\", 'CRSElapsedTime')"),
    ("actual_elapsed_time", "INTEGER", "bts_int(\"ActualElapsedTime\", 'ActualElapsedTime')"),
    ("distance", "INTEGER", "bts_int(\"Distance\", 'Distance')"),
    ("carrier_raw", "", "bts_int(\"CarrierDelay\", 'CarrierDelay')"),
    ("weather_raw", "", "bts_int(\"WeatherDelay\", 'WeatherDelay')"),
    ("nas_raw", "", "bts_int(\"NASDelay\", 'NASDelay')"),
    ("security_raw", "", "bts_int(\"SecurityDelay\", 'SecurityDelay')"),
    ("late_aircraft_raw", "", "bts_int(\"LateAircraftDelay\", 'LateAircraftDelay')"),
)

# Columns computed from the typed row ``a``.
_DERIVED_COLUMNS: tuple[tuple[str, str, str], ...] = (
    ("arr_delay", "INTEGER", "CASE WHEN a.cancelled THEN NULL ELSE a.arr_delay_raw END"),
    ("carrier_delay", "INTEGER", f"cause_of(a.carrier_raw, {_OUTCOME})"),
    ("weather_delay", "INTEGER", f"cause_of(a.weather_raw, {_OUTCOME})"),
    ("nas_delay", "INTEGER", f"cause_of(a.nas_raw, {_OUTCOME})"),
    ("security_delay", "INTEGER", f"cause_of(a.security_raw, {_OUTCOME})"),
    ("late_aircraft_delay", "INTEGER", f"cause_of(a.late_aircraft_raw, {_OUTCOME})"),
    (
        # Late and operated, but no cause minutes: the zeros here are not information.
        "causes_missing",
        "BOOLEAN NOT NULL",
        "causes_missing_of(a.carrier_raw, a.weather_raw, a.nas_raw, a.security_raw, "
        f"a.late_aircraft_raw, {_OUTCOME})",
    ),
    ("dep_window", "VARCHAR", "dep_window_of(a.crs_dep_minute)"),
    ("season", "VARCHAR NOT NULL", "season_of(MONTH(a.flight_date))"),
    ("is_delay_15", "BOOLEAN", f"delay_15_of({_OUTCOME})"),
    ("is_severe_3hr_or_cancel", "BOOLEAN", "severe_of(a.arr_delay_raw, a.cancelled, a.diverted)"),
)

BTS_COLUMNS = (
    "FlightDate",
    "Marketing_Airline_Network",
    "Operating_Airline",
    "Tail_Number",
    "OriginAirportID",
    "Origin",
    "DestAirportID",
    "Dest",
    "CRSDepTime",
    "DepTime",
    "DepDelay",
    "DepTimeBlk",
    "CRSArrTime",
    "ArrTime",
    "ArrDelay",
    "ArrDel15",
    "Cancelled",
    "CancellationCode",
    "Diverted",
    "DivReachedDest",
    "DivArrDelay",
    "Duplicate",
    "CRSElapsedTime",
    "ActualElapsedTime",
    "Distance",
    "CarrierDelay",
    "WeatherDelay",
    "NASDelay",
    "SecurityDelay",
    "LateAircraftDelay",
)


def _flights_ddl() -> str:
    kept = [c for c in (*_TYPED_COLUMNS, *_DERIVED_COLUMNS) if c[1]]
    columns = ", ".join(f"{name} {sql_type}" for name, sql_type, _ in kept)
    return f"CREATE TABLE IF NOT EXISTS flights (year_month VARCHAR NOT NULL, {columns})"


def _insert_sql() -> str:
    typed = ", ".join(f"{expr} AS {name}" for name, _, expr in _TYPED_COLUMNS)
    passed = [(name, f"a.{name}") for name, sql_type, _ in _TYPED_COLUMNS if sql_type]
    derived = [(name, expr) for name, _, expr in _DERIVED_COLUMNS]
    names = ", ".join(name for name, _ in passed + derived)
    values = ", ".join(expr for _, expr in passed + derived)
    return (
        f"INSERT INTO flights (year_month, {names}) "
        f"SELECT ?, {values} FROM (SELECT {typed} FROM raw_flights) AS a"
    )


def _metadata_code(column: str) -> str:
    """SQL for the code to look up in ``airports``; the stored flight code is left as is."""
    aliases = HISTORICAL_IATA_ALIASES.items()
    branches = " ".join(f"WHEN '{old}' THEN '{new}'" for old, new in aliases)
    return f"CASE {column} {branches} ELSE {column} END"


def connect(db_path: Path | str) -> duckdb.DuckDBPyConnection:
    """Open the database and ensure tables, macros and the enriched view exist."""
    if db_path != ":memory:":
        Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    con = duckdb.connect(str(db_path))
    for statement in MACRO_SQL:
        con.execute(statement)
    con.execute(_flights_ddl())
    con.execute(
        """CREATE TABLE IF NOT EXISTS airports (
            iata_code VARCHAR PRIMARY KEY, ident VARCHAR NOT NULL, type VARCHAR, name VARCHAR,
            municipality VARCHAR, iso_country VARCHAR NOT NULL, iso_region VARCHAR,
            latitude_deg DOUBLE NOT NULL, longitude_deg DOUBLE NOT NULL,
            scheduled_service BOOLEAN NOT NULL)"""
    )
    con.execute(
        """CREATE TABLE IF NOT EXISTS ingest_log (
            year_month VARCHAR PRIMARY KEY, source_file VARCHAR NOT NULL,
            rows_loaded BIGINT NOT NULL, duplicate_y_rows BIGINT NOT NULL,
            late_rows_without_causes BIGINT NOT NULL, loaded_at TIMESTAMPTZ NOT NULL)"""
    )
    # Left joins: a flight is never lost because its airport has no metadata.
    con.execute(
        f"""CREATE OR REPLACE VIEW flights_enriched AS
        SELECT f.*,
            o.name AS origin_name, o.municipality AS origin_city, o.iso_region AS origin_region,
            o.latitude_deg AS origin_lat, o.longitude_deg AS origin_lon,
            d.name AS dest_name, d.municipality AS dest_city, d.iso_region AS dest_region,
            d.latitude_deg AS dest_lat, d.longitude_deg AS dest_lon
        FROM flights AS f
        LEFT JOIN airports AS o ON o.iata_code = {_metadata_code("f.origin")}
        LEFT JOIN airports AS d ON d.iata_code = {_metadata_code("f.dest")}"""
    )
    # Keyed by DOT airport ID, so an airport that changed code still counts once.
    con.execute(
        """CREATE OR REPLACE VIEW airport_departures AS
        SELECT origin_airport_id AS airport_id, arg_max(origin, flight_date) AS latest_code,
            COUNT(*) AS departures,
            ROW_NUMBER() OVER (ORDER BY COUNT(*) DESC, origin_airport_id) AS volume_rank
        FROM flights GROUP BY origin_airport_id"""
    )
    return con


@contextmanager
def _transaction(con: duckdb.DuckDBPyConnection) -> Iterator[None]:
    con.execute("BEGIN")
    try:
        yield
    except BaseException:
        con.rollback()
        raise
    con.commit()


def clean_header(header_line: str) -> list[str]:
    """Split a CSV header, removing any BOM and padding. Trailing commas give ``""`` names."""
    # The BOM must go before parsing: in front of a quoted name it would keep the quotes.
    names = next(csv.reader([header_line.lstrip("\ufeff")]), [])
    return [name.lstrip("\ufeff").strip() for name in names]


def require_columns(header: Sequence[str], required: Sequence[str], source: str) -> None:
    """Raise ``MissingColumnsError`` unless every required column appears exactly once."""
    named = [name for name in header if name]
    missing = [name for name in required if name not in named]
    if missing:
        raise MissingColumnsError(f"{source}: missing expected columns: {', '.join(missing)}")
    repeated = [name for name in required if named.count(name) > 1]
    if repeated:
        raise IngestError(f"{source}: repeated columns: {', '.join(repeated)}")


def single_csv_member(archive: zipfile.ZipFile) -> str:
    """Return the only CSV in a BTS ZIP (which also ships a readme)."""
    members = [name for name in archive.namelist() if name.lower().endswith(".csv")]
    if len(members) != 1:
        raise IngestError(f"expected exactly one CSV in the ZIP, found {members}")
    return members[0]


def _load_month_rows(con: duckdb.DuckDBPyConnection, zip_path: Path, month: Month) -> None:
    """Stream one month's CSV out of its ZIP, in batches, into ``flights``."""
    with zipfile.ZipFile(zip_path) as archive:
        member = single_csv_member(archive)
        with archive.open(member) as stream:
            header = clean_header(stream.readline().decode("utf-8"))
        require_columns(header, BTS_COLUMNS, f"{zip_path.name}/{member}")
        with archive.open(member) as stream:
            reader = pa_csv.open_csv(
                stream,
                read_options=pa_csv.ReadOptions(
                    # Positional names, so the unnamed trailing column needs a placeholder.
                    column_names=[name or f"__unnamed_{i}" for i, name in enumerate(header)],
                    skip_rows=1,
                ),
                convert_options=pa_csv.ConvertOptions(
                    include_columns=list(BTS_COLUMNS),
                    column_types=dict.fromkeys(BTS_COLUMNS, pa.string()),
                    strings_can_be_null=True,
                    null_values=[""],
                ),
            )
            con.register("raw_flights", reader)
            con.execute(_insert_sql(), [str(month)])


def load_month(
    con: duckdb.DuckDBPyConnection, zip_path: Path, month: Month, parquet_dir: Path
) -> int:
    """Replace one month in ``flights``, then export it to Parquet. Returns rows loaded."""
    key = str(month)
    try:
        with _transaction(con):
            con.execute("DELETE FROM flights WHERE year_month = ?", [key])
            _load_month_rows(con, zip_path, month)
            [(rows, wrong_month, duplicates, no_causes)] = con.execute(
                """SELECT COUNT(*),
                    COUNT(*) FILTER (strftime(flight_date, '%Y-%m') <> year_month),
                    COUNT(*) FILTER (duplicate_flag = 'Y'),
                    COUNT(*) FILTER (causes_missing)
                FROM flights WHERE year_month = ?""",
                [key],
            ).fetchall()
            if rows == 0:
                raise IngestError("the CSV has no data rows")
            if wrong_month:
                raise IngestError(f"{wrong_month} of {rows} rows are dated outside {key}")
            con.execute("DELETE FROM ingest_log WHERE year_month = ?", [key])
            con.execute(
                "INSERT INTO ingest_log VALUES (?, ?, ?, ?, ?, now())",
                [key, zip_path.name, rows, duplicates, no_causes],
            )
    except MissingColumnsError:
        raise
    except (IngestError, duckdb.Error, pa.ArrowException, zipfile.BadZipFile, UnicodeError) as exc:
        raise IngestError(f"{zip_path.name}: {exc}") from exc
    finally:
        con.unregister("raw_flights")

    parquet_dir.mkdir(parents=True, exist_ok=True)
    target = parquet_dir / f"flights_{key}.parquet"
    part = target.with_name(target.name + ".part")
    try:
        part_sql = str(part).replace("'", "''")
        con.execute(
            f"COPY (SELECT * FROM flights WHERE year_month = '{key}') "
            f"TO '{part_sql}' (FORMAT parquet, COMPRESSION zstd)"
        )
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)
    log.info(
        "%s: %d rows (%d flagged Duplicate=Y, %d late without causes)",
        key, rows, duplicates, no_causes,
    )  # fmt: skip
    return rows


def load_airports(con: duckdb.DuckDBPyConnection, csv_path: Path) -> int:
    """Replace ``airports`` with one row per domestic IATA code. Returns rows loaded."""
    with csv_path.open(encoding="utf-8", newline="") as handle:
        require_columns(clean_header(handle.readline()), AIRPORT_COLUMNS, csv_path.name)
    countries = ", ".join(f"'{code}'" for code in DOMESTIC_ISO_COUNTRIES)
    try:
        with _transaction(con):
            con.execute("DELETE FROM airports")
            con.execute(
                f"""INSERT INTO airports BY NAME
                WITH eligible AS (
                    SELECT *, UPPER(TRIM(iata_code)) AS iata
                    FROM read_csv(?, header = true, all_varchar = true)
                    WHERE iso_country IN ({countries})
                        AND type IS DISTINCT FROM 'closed'
                        AND NULLIF(TRIM(iata_code), '') IS NOT NULL
                ), ranked AS (
                    SELECT *, ROW_NUMBER() OVER (PARTITION BY iata ORDER BY
                        CASE type WHEN 'large_airport' THEN 0 WHEN 'medium_airport' THEN 1
                            WHEN 'small_airport' THEN 2 ELSE 3 END,
                        CASE WHEN scheduled_service = 'yes' THEN 0 ELSE 1 END,
                        ident) AS choice
                    FROM eligible
                )
                SELECT iata AS iata_code, ident, type, name, municipality, iso_country, iso_region,
                    CAST(latitude_deg AS DOUBLE) AS latitude_deg,
                    CAST(longitude_deg AS DOUBLE) AS longitude_deg,
                    COALESCE(scheduled_service = 'yes', FALSE) AS scheduled_service
                FROM ranked WHERE choice = 1""",
                [str(csv_path)],
            )
            [(rows,)] = con.execute("SELECT COUNT(*) FROM airports").fetchall()
            if rows == 0:
                raise IngestError("no domestic airports found")
    except (IngestError, duckdb.Error) as exc:
        raise IngestError(f"{csv_path.name}: {exc}") from exc
    return rows


def unmatched_airports(con: duckdb.DuckDBPyConnection) -> list[tuple[str, int]]:
    """Airport codes used by flights but absent from ``airports``, with flight-end counts."""
    return con.execute(
        f"""SELECT code, COUNT(*) AS n
        FROM (SELECT origin AS code FROM flights UNION ALL SELECT dest FROM flights)
        WHERE {_metadata_code("code")} NOT IN (SELECT iata_code FROM airports)
        GROUP BY code ORDER BY n DESC, code"""
    ).fetchall()


def find_month_zips(bts_dir: Path, months: Sequence[Month]) -> dict[Month, Path]:
    """Locate each month's ZIP under either spelling; missing or ambiguous months raise."""
    found: dict[Month, list[Path]] = {month: [] for month in months}
    for path in sorted(bts_dir.glob("*.zip")):
        month = month_from_zip_name(path.name)
        if month in found:
            found[month].append(path)
    missing = [str(month) for month, paths in found.items() if not paths]
    if missing:
        raise IngestError(f"no ZIP in {bts_dir} for: {', '.join(missing)}")
    ambiguous = [str(month) for month, paths in found.items() if len(paths) > 1]
    if ambiguous:
        raise IngestError(f"more than one ZIP in {bts_dir} for: {', '.join(ambiguous)}")
    return {month: paths[0] for month, paths in found.items()}


def run(raw_dir: Path, db_path: Path, processed_dir: Path, months: Sequence[Month]) -> None:
    """Load airports and every requested month."""
    zips = find_month_zips(raw_dir / BTS_SUBDIR, months)
    airports_csv = raw_dir / AIRPORTS_RELPATH
    if not airports_csv.exists():
        raise IngestError(f"missing {airports_csv}")
    con = connect(db_path)
    try:
        log.info("airports: %d rows", load_airports(con, airports_csv))
        for month, zip_path in zips.items():
            load_month(con, zip_path, month, processed_dir / "flights")
        for code, count in unmatched_airports(con):
            log.warning("airport %s has no metadata (%d flight ends)", code, count)
    finally:
        con.close()


def main(argv: Sequence[str] | None = None) -> int:
    """Command-line entry point."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--start", type=Month.parse, default=START_MONTH, metavar="YYYY-MM")
    parser.add_argument("--end", type=Month.parse, default=END_MONTH, metavar="YYYY-MM")
    parser.add_argument("--raw-dir", type=Path, default=RAW_DIR)
    parser.add_argument("--db", type=Path, default=DB_PATH)
    parser.add_argument("--processed-dir", type=Path, default=PROCESSED_DIR)
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")
    try:
        months = month_range(args.start, args.end)
    except ValueError as exc:
        parser.error(str(exc))
    try:
        run(args.raw_dir, args.db, args.processed_dir, months)
    except IngestError as exc:
        log.error("%s", exc)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
