"""Synthetic fixtures. Nothing here reads ``data/`` or touches the network."""

from __future__ import annotations

import csv
import io
import socket
import zipfile
from collections.abc import Callable, Iterator, Sequence
from pathlib import Path

import duckdb
import pytest

from flight_check import ingest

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
