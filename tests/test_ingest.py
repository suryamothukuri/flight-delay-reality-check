"""Loader behaviour on synthetic ZIP and CSV files."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path

import duckdb
import pytest
from conftest import BASE_ROW, bts_csv, zip_bytes

from flight_check import ingest
from flight_check.config import Month, canonical_zip_name

JAN = Month(2025, 1)
MakeFile = Callable[..., Path]
Con = duckdb.DuckDBPyConnection


def load(con: Con, zip_path: Path, tmp_path: Path) -> int:
    return ingest.load_month(con, zip_path, JAN, tmp_path / "out")


def count(con: Con, table: str = "flights") -> int:
    return con.execute(f"SELECT COUNT(*) FROM {table}").fetchall()[0][0]


def test_fixture_covers_every_required_column() -> None:
    assert set(ingest.BTS_COLUMNS) <= set(BASE_ROW)
    assert len(ingest.BTS_COLUMNS) == 30


@pytest.mark.parametrize("bom", [False, True])
def test_clean_header(bom: bool) -> None:
    line = '"Year","Operating_Airline ",\r\n'
    names = ingest.clean_header(("\ufeff" if bom else "") + line)
    assert names == ["Year", "Operating_Airline", ""]


def test_loads_messy_header_and_decimal_text(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    path = make_zip([{}], rename={"Operating_Airline": "Operating_Airline "}, bom=True)
    assert load(con, path, tmp_path) == 1
    [row] = con.execute(
        """SELECT operating_airline, dep_delay, arr_delay, distance, cancelled, crs_dep_minute,
            dep_window, season, is_delay_15, is_severe_3hr_or_cancel, carrier_delay FROM flights"""
    ).fetchall()
    assert row == ("9E", -4, -5, 1547, False, 540, "midday", "winter", False, False, None)


def test_bom_directly_before_a_required_column(
    con: Con, make_zip: MakeFile, tmp_path: Path
) -> None:
    path = make_zip([{}], drop=["Year"], bom=True)  # FlightDate becomes the first column
    assert load(con, path, tmp_path) == 1


@pytest.mark.parametrize("column", ["LateAircraftDelay", "Marketing_Airline_Network", "Duplicate"])
def test_missing_column_fails(
    con: Con, make_zip: MakeFile, tmp_path: Path, column: str
) -> None:
    with pytest.raises(ingest.MissingColumnsError, match=column):
        load(con, make_zip([{}], drop=[column]), tmp_path)
    assert count(con) == 0


def test_outcomes_stay_distinct(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    late = {"ArrDelay": "180.00", "ArrDel15": "1.00", "NASDelay": "180.00"}
    cancelled = {
        "Tail_Number": "", "DepTime": "", "DepDelay": "", "ArrTime": "", "ArrDelay": "0.00",
        "ArrDel15": "", "Cancelled": "1.00", "CancellationCode": "B", "CarrierDelay": "0.00",
    }  # fmt: skip
    diverted = {
        "ArrDelay": "", "ArrDel15": "", "Diverted": "1.00", "DivReachedDest": "1.00",
        "DivArrDelay": "240.00",
    }  # fmt: skip
    no_causes = {"ArrDelay": "15.00", "ArrDel15": "1.00"}
    zero_causes = {"ArrDelay": "332.00", "ArrDel15": "1.00"} | dict.fromkeys(
        ("CarrierDelay", "WeatherDelay", "NASDelay", "SecurityDelay", "LateAircraftDelay"), "0.00"
    )
    rows = [
        row | {"OriginAirportID": str(i)}
        for i, row in enumerate([late, cancelled, diverted, no_causes, zero_causes])
    ]
    load(con, make_zip(rows), tmp_path)
    result = con.execute(
        """SELECT arr_delay, is_delay_15, is_severe_3hr_or_cancel, carrier_delay, nas_delay,
            div_arr_delay, causes_missing FROM flights ORDER BY origin_airport_id"""
    ).fetchall()
    assert result == [
        (180, True, True, 0, 180, None, False),
        (None, None, True, None, None, None, False),
        (None, None, None, None, None, 240, False),
        (15, True, False, 0, 0, None, True),
        (332, True, True, 0, 0, None, True),
    ]
    assert con.execute("SELECT late_rows_without_causes FROM ingest_log").fetchall() == [(2,)]


def test_midnight_and_leading_zero_times(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    load(con, make_zip([{"CRSDepTime": "2400", "DepTime": "5", "ArrTime": "2400"}]), tmp_path)
    assert con.execute(
        """SELECT crs_dep_minute, crs_dep_next_day, dep_minute, dep_next_day, arr_minute,
            arr_next_day, dep_window FROM flights"""
    ).fetchall() == [(0, True, 5, False, 0, True, "late_night")]


@pytest.mark.parametrize(
    ("bad", "message"),
    [
        ({"Cancelled": "2.00"}, "Cancelled: expected 0 or 1"),
        ({"Cancelled": ""}, "NOT NULL"),
        ({"ArrDelay": "1.50"}, "ArrDelay: expected a whole number"),
        ({"DepTime": "1260"}, "DepTime: invalid hhmm"),
        ({"FlightDate": "January"}, "unrecognised date"),
        ({"FlightDate": "2025-02-01"}, "outside 2025-01"),
    ],
)
def test_bad_values_stop_the_load_and_keep_the_old_month(
    con: Con, make_zip: MakeFile, tmp_path: Path, bad: dict[str, str], message: str
) -> None:
    load(con, make_zip([{}, {}]), tmp_path)
    with pytest.raises(ingest.IngestError, match=message):
        load(con, make_zip([{}, bad]), tmp_path)
    assert count(con) == 2


def test_empty_month_fails(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    with pytest.raises(ingest.IngestError):
        load(con, make_zip([]), tmp_path)


def test_compact_dates_are_accepted(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    assert load(con, make_zip([{"FlightDate": "20250115"}]), tmp_path) == 1


def test_reload_is_idempotent_and_counts_duplicates(
    con: Con, make_zip: MakeFile, tmp_path: Path
) -> None:
    path = make_zip([{}, {"Duplicate": "Y"}])
    load(con, path, tmp_path)
    load(con, path, tmp_path)
    assert count(con) == 2  # Duplicate=Y rows are flagged, not dropped
    logged = con.execute("SELECT year_month, rows_loaded, duplicate_y_rows FROM ingest_log")
    assert logged.fetchall() == [("2025-01", 2, 1)]
    parquet = tmp_path / "out" / "flights_2025-01.parquet"
    exported = con.execute("SELECT COUNT(*) FROM read_parquet(?)", [str(parquet)]).fetchall()
    assert exported == [(2,)]
    assert not list((tmp_path / "out").glob("*.part"))


def test_streams_across_batches(con: Con, make_zip: MakeFile, tmp_path: Path) -> None:
    """About 2 MB of CSV, more than one pyarrow block, loads completely."""
    assert load(con, make_zip([{}] * 10_000), tmp_path) == 10_000


def test_airport_choice_is_deterministic(con: Con, make_airports: MakeFile) -> None:
    path = make_airports(
        [
            {"ident": "SMALL", "type": "small_airport", "iata_code": "ATL"},
            {"ident": "BIG", "type": "large_airport", "iata_code": " atl "},
            {"ident": "NOSVC", "type": "medium_airport", "iata_code": "BBB",
             "scheduled_service": "no"},
            {"ident": "SVC", "type": "medium_airport", "iata_code": "BBB"},
            {"ident": "Z2", "iata_code": "CCC"},
            {"ident": "Z1", "iata_code": "CCC"},
            {"ident": "GONE", "type": "closed", "iata_code": "DDD"},
            {"ident": "BLANK", "iata_code": ""},
            {"ident": "CANADA", "iata_code": "YYZ", "iso_country": "CA"},
            {"ident": "TJSJ", "iata_code": "SJU", "iso_country": "PR"},
        ]
    )  # fmt: skip
    assert ingest.load_airports(con, path) == 4
    chosen = con.execute("SELECT iata_code, ident FROM airports ORDER BY 1").fetchall()
    assert chosen == [("ATL", "BIG"), ("BBB", "SVC"), ("CCC", "Z1"), ("SJU", "TJSJ")]


def test_enriched_view_neither_drops_nor_multiplies_flights(
    con: Con, make_zip: MakeFile, make_airports: MakeFile, tmp_path: Path
) -> None:
    airports = [
        {"ident": "A", "iata_code": "ATL"},
        {"ident": "B", "iata_code": "ATL"},
        {"ident": "TJSJ", "iata_code": "SJU", "iso_country": "PR", "name": "San Juan"},
    ]
    ingest.load_airports(con, make_airports(airports))
    load(con, make_zip([{}, {"Dest": "QQQ"}]), tmp_path)
    rows = con.execute("SELECT dest, dest_name FROM flights_enriched ORDER BY dest").fetchall()
    assert rows == [("QQQ", None), ("SJU", "San Juan")]
    assert ingest.unmatched_airports(con) == [("QQQ", 1)]


def test_renamed_airport_matches_metadata_and_counts_once(
    con: Con, make_zip: MakeFile, make_airports: MakeFile, tmp_path: Path
) -> None:
    ingest.load_airports(
        con, make_airports([{"iata_code": "DJT", "name": "Palm Beach"}, {"iata_code": "SJU"}])
    )
    old = {"Origin": "PBI", "OriginAirportID": "14027", "FlightDate": "2025-01-02"}
    new = old | {"Origin": "DJT", "FlightDate": "2025-01-03"}
    load(con, make_zip([old, new]), tmp_path)
    rows = con.execute(
        "SELECT origin, origin_name FROM flights_enriched ORDER BY flight_date"
    ).fetchall()
    assert rows == [("PBI", "Palm Beach"), ("DJT", "Palm Beach")]  # raw codes are kept
    assert ingest.unmatched_airports(con) == []
    volumes = con.execute("SELECT * FROM airport_departures").fetchall()
    assert volumes == [(14027, "DJT", 2, 1)]


def test_cli_end_to_end(tmp_path: Path, make_airports: MakeFile) -> None:
    raw = tmp_path / "raw"
    (raw / "bts").mkdir(parents=True)
    (raw / "ourairports").mkdir()
    make_airports([{"iata_code": "ATL"}]).rename(raw / "ourairports" / "airports.csv")
    args = ["--start", "2025-01", "--end", "2025-01", "--raw-dir", str(raw)]
    args += ["--db", str(tmp_path / "t.duckdb"), "--processed-dir", str(tmp_path / "processed")]
    assert ingest.main(args) == 1  # the ZIP is missing
    (raw / "bts" / canonical_zip_name(JAN)).write_bytes(zip_bytes(bts_csv([{}])))
    assert ingest.main(args) == 0
    assert (tmp_path / "processed" / "flights" / "flights_2025-01.parquet").exists()
