"""Synthetic fixtures. Nothing here reads ``data/`` or touches the network."""

from __future__ import annotations

import csv
import io
import socket
import zipfile
from collections import defaultdict
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path

import duckdb
import pytest

from flight_check import exports, ingest
from flight_check.config import Month

Con = duckdb.DuckDBPyConnection
Row = dict[str, str]

# An on-time ATL-SJU flight, with columns in a plausible BTS order and formats.
BASE_ROW: Row = {
    "Year": "2025",
    "FlightDate": "2025-01-15",
    "Marketing_Airline_Network": "DL",
    "Operating_Airline": "9E",
    "Tail_Number": "N100XX",
    "OriginAirportID": "10397",
    "Origin": "ATL",
    "OriginCityName": "Atlanta, GA",
    "DestAirportID": "14843",
    "Dest": "SJU",
    "CRSDepTime": "0900",
    "DepTime": "0856",
    "DepDelay": "-4.00",
    "DepTimeBlk": "0900-0959",
    "CRSArrTime": "1330",
    "ArrTime": "1325",
    "ArrDelay": "-5.00",
    "ArrDel15": "0.00",
    "Cancelled": "0.00",
    "CancellationCode": "",
    "Diverted": "0.00",
    "CRSElapsedTime": "210.00",
    "ActualElapsedTime": "209.00",
    "Distance": "1547.00",
    "CarrierDelay": "",
    "WeatherDelay": "",
    "NASDelay": "",
    "SecurityDelay": "",
    "LateAircraftDelay": "",
    "Duplicate": "N",
    "DivReachedDest": "",
    "DivArrDelay": "",
}

LoadRows = Callable[..., Con]
AIRPORT_FIELDS = ("id", *ingest.AIRPORT_COLUMNS)


@pytest.fixture(autouse=True)
def no_network(monkeypatch: pytest.MonkeyPatch) -> None:
    """Fail any test that tries to reach the network."""

    def blocked(*_args: object, **_kwargs: object) -> None:
        raise AssertionError("tests must not use the network")

    monkeypatch.setattr(socket.socket, "connect", blocked)
    monkeypatch.setattr(socket, "getaddrinfo", blocked)


def bts_csv(
    rows: Sequence[Row],
    drop: Sequence[str] = (),
    rename: dict[str, str] | None = None,
    bom: bool = False,
) -> bytes:
    """Render BTS-style CSV: quoted fields and a trailing comma on every line."""
    columns = [name for name in BASE_ROW if name not in drop]
    header = [(rename or {}).get(name, name) for name in columns]
    lines = [header, *([(BASE_ROW | row)[name] for name in columns] for row in rows)]
    text = "".join(",".join(f'"{value}"' for value in line) + ",\n" for line in lines)
    return text.encode("utf-8-sig" if bom else "utf-8")


def zip_bytes(csv_content: bytes) -> bytes:
    """Wrap a CSV the way BTS does, next to a readme."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as archive:
        archive.writestr("On_Time_(Beginning_January_2018)_2025_1.csv", csv_content)
        archive.writestr("readme.html", "<html></html>")
    return out.getvalue()


@pytest.fixture
def make_zip(tmp_path: Path) -> Callable[..., Path]:
    """Write a synthetic BTS ZIP; keyword arguments go to ``bts_csv``."""

    def make(rows: Sequence[Row], **options: object) -> Path:
        path = tmp_path / "bts.zip"
        path.write_bytes(zip_bytes(bts_csv(rows, **options)))
        return path

    return make


@pytest.fixture
def make_airports(tmp_path: Path) -> Callable[[Sequence[Row]], Path]:
    """Write a synthetic OurAirports CSV."""

    def make(rows: Sequence[Row]) -> Path:
        base = {
            "id": "1", "ident": "KXXX", "type": "large_airport", "name": "Test Field",
            "latitude_deg": "33.6", "longitude_deg": "-84.4", "iso_country": "US",
            "iso_region": "US-GA", "municipality": "Testville", "scheduled_service": "yes",
            "iata_code": "",
        }  # fmt: skip
        path = tmp_path / "airports.csv"
        with path.open("w", encoding="utf-8", newline="") as handle:
            writer = csv.DictWriter(handle, AIRPORT_FIELDS)
            writer.writeheader()
            writer.writerows(base | row for row in rows)
        return path

    return make


@pytest.fixture
def con() -> Iterator[duckdb.DuckDBPyConnection]:
    """An in-memory database with the project schema and macros."""
    connection = ingest.connect(":memory:")
    yield connection
    connection.close()


# --- Flights and databases for the export and modeling tests ---
IDS = {"ATL": "10397", "SJU": "14843", "PBI": "14027", "DJT": "14027", "ORD": "13930",
       "GUM": "12016", "HNL": "12173", "OGG": "13830"}  # fmt: skip
CAUSES = ("CarrierDelay", "WeatherDelay", "NASDelay", "SecurityDelay", "LateAircraftDelay")


def flight(
    day: str = "2025-01-15",
    route: str = "ATL-SJU",
    carrier: str = "DL",
    delay: int = 0,
    causes: Sequence[int] | None = None,
    **fields: str,
) -> Row:
    """A completed flight arriving ``delay`` minutes late; causes default to carrier delay."""
    origin, dest = route.split("-")
    row = {
        "FlightDate": day, "Origin": origin, "Dest": dest, "OriginAirportID": IDS[origin],
        "DestAirportID": IDS[dest], "Marketing_Airline_Network": carrier,
        "Operating_Airline": carrier, "ArrDelay": f"{delay}.00",
        "ArrDel15": f"{int(delay >= 15)}.00",
    }  # fmt: skip
    if delay >= 15:
        minutes = causes if causes is not None else (delay, 0, 0, 0, 0)
        row |= {name: f"{value}.00" for name, value in zip(CAUSES, minutes, strict=True)}
    return row | fields


def cancelled(**kwargs: str) -> Row:
    return flight(**kwargs) | {
        "Cancelled": "1.00", "DepTime": "", "DepDelay": "", "ArrTime": "", "ArrDelay": "",
        "ArrDel15": "", "ActualElapsedTime": "", "CancellationCode": "A",
    }  # fmt: skip


def diverted(reached_late: int | None = None, **kwargs: str) -> Row:
    reached = reached_late is not None
    return flight(**kwargs) | {
        "Diverted": "1.00", "ArrDelay": "", "ArrDel15": "", "ActualElapsedTime": "",
        "DivReachedDest": f"{int(reached)}.00",
        "DivArrDelay": f"{reached_late}.00" if reached else "",
    }  # fmt: skip


@pytest.fixture
def load_rows(tmp_path: Path, make_airports: Callable[[Sequence[Row]], Path]) -> LoadRows:
    """Load rows through the real ingestion code into a database file."""

    def load(rows: Sequence[Row], prepare: bool = True) -> Con:
        con = ingest.connect(tmp_path / "test.duckdb")
        labels = [{"iata_code": code, "ident": code} for code in ("ATL", "DJT", "ORD")]
        labels += [{"iata_code": "SJU", "ident": "SJU", "iso_country": "PR"}]
        labels += [{"iata_code": "GUM", "ident": "GUM", "iso_country": "GU"}]
        labels += [{"iata_code": c, "ident": c, "iso_region": "US-HI"} for c in ("HNL", "OGG")]
        ingest.load_airports(con, make_airports(labels))
        months = defaultdict(list)
        for row in rows:
            months[row["FlightDate"][:7]].append(row)
        for text, month_rows in months.items():
            path = tmp_path / f"{text}.zip"
            path.write_bytes(zip_bytes(bts_csv(month_rows)))
            ingest.load_month(con, path, Month.parse(text), tmp_path / "parquet")
        if prepare:
            exports.prepare(con)
        return con

    return load
