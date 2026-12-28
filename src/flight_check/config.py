"""Project paths, locked scope, canonical buckets and documented data caveats."""

from __future__ import annotations

import re
from datetime import date
from pathlib import Path
from typing import Literal, NamedTuple

from pydantic import BaseModel, ConfigDict

# --- Paths (resolved from the repo root; the package is used as an editable install) ---
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
DB_PATH = DATA_DIR / "flight_check.duckdb"

# Locations below a raw-data directory, shared by the downloader and the loader.
BTS_SUBDIR = "bts"
AIRPORTS_RELPATH = "ourairports/airports.csv"
MANIFEST_NAME = "manifest.json"

# --- Sources ---
PREZIP_INDEX_URL = "https://transtats.bts.gov/PREZIP/"
AIRPORTS_URL = "https://davidmegginson.github.io/ourairports-data/airports.csv"

# The parentheses are optional: published links have been seen without them.
BTS_ZIP_PATTERN = re.compile(
    r"On_Time_Marketing_Carrier_On_Time_Performance_"
    r"\(?Beginning_January_2018\)?_(?P<year>\d{4})_(?P<month>\d{1,2})\.zip",
    re.IGNORECASE,
)


class Month(NamedTuple):
    """A calendar month. Sorts chronologically and prints as ``YYYY-MM``."""

    year: int
    month: int

    def __str__(self) -> str:
        return f"{self.year:04d}-{self.month:02d}"

    @classmethod
    def parse(cls, text: str) -> Month:
        """Parse ``YYYY-MM``; raises ``ValueError`` on anything else."""
        match = re.fullmatch(r"(\d{4})-(\d{2})", text)
        if not match or not 1 <= int(match[2]) <= 12:
            raise ValueError(f"expected YYYY-MM, got {text!r}")
        return cls(int(match[1]), int(match[2]))


START_MONTH = Month(2025, 1)
END_MONTH = Month(2026, 10)


def month_range(start: Month, end: Month) -> list[Month]:
    """Return every month from start to end inclusive, enforcing the locked window."""
    if start > end:
        raise ValueError(f"start {start} is after end {end}")
    if start < START_MONTH or end > END_MONTH:
        raise ValueError(f"{start}..{end} is outside the locked range {START_MONTH}..{END_MONTH}")
    first = start.year * 12 + start.month - 1
    last = end.year * 12 + end.month - 1
    return [Month(i // 12, i % 12 + 1) for i in range(first, last + 1)]


def month_from_zip_name(name: str) -> Month | None:
    """Return the month encoded in a BTS Marketing Carrier ZIP name, if it is one."""
    match = BTS_ZIP_PATTERN.fullmatch(name)
    if not match or not 1 <= int(match["month"]) <= 12:
        return None
    return Month(int(match["year"]), int(match["month"]))


def canonical_zip_name(month: Month) -> str:
    """Local filename used for a downloaded month."""
    return (
        "On_Time_Marketing_Carrier_On_Time_Performance_Beginning_January_2018_"
        f"{month.year}_{month.month}.zip"
    )


# --- Analysis constants ---
TOP_AIRPORTS_LIMIT = 50
MIN_SAMPLE_SIZE = 30
SEVERE_DELAY_MINUTES = 180

# BTS treats these as domestic; OurAirports gives each territory its own ISO country code.
DOMESTIC_ISO_COUNTRIES = ("US", "PR", "VI", "GU", "AS", "MP")


class DepWindow(NamedTuple):
    """Scheduled-departure window as minutes of the day, end exclusive. May wrap midnight."""

    name: str
    start: int
    end: int


# Based on scheduled (CRS) departure time, so windows are known before departure.
DEP_WINDOWS = (
    DepWindow("early_morning", 5 * 60, 9 * 60),
    DepWindow("midday", 9 * 60, 15 * 60),
    DepWindow("afternoon_evening", 15 * 60, 21 * 60),
    DepWindow("late_night", 21 * 60, 5 * 60),
)

SEASONS: dict[str, tuple[int, ...]] = {
    "winter": (12, 1, 2),
    "spring": (3, 4, 5),
    "summer": (6, 7, 8),
    "fall": (9, 10, 11),
}


# --- Documented caveats (surfaced in export metadata and the UI in later phases) ---
class StructuralBreak(BaseModel):
    """A dated event that makes months before and after not directly comparable."""

    model_config = ConfigDict(frozen=True)

    id: str
    title: str
    first_affected_flight_date: date
    date_status: Literal["confirmed", "provisional"]
    affected_codes: tuple[str, ...] = ()
    partial_month: str | None = None
    note: str
    source: str


class Caveat(BaseModel):
    """A standing limitation of the source data."""

    model_config = ConfigDict(frozen=True)

    id: str
    note: str


STRUCTURAL_BREAKS = (
    StructuralBreak(
        id="hawaiian_code_to_alaska",
        title="Hawaiian flights move from HA to AS",
        first_affected_flight_date=date(2026, 4, 22),
        date_status="provisional",
        affected_codes=("HA", "AS"),
        partial_month="2026-04",
        note=(
            "Press reports say the HA code was replaced by AS on this date. How and when BTS files "
            "reflect it is unconfirmed: verify from monthly Marketing/Operating counts once "
            "downloaded."
        ),
        source="https://onemileatatime.com/news/hawaiian-ha-code-retired-replaced/",
    ),
    StructuralBreak(
        id="spirit_shutdown",
        title="Spirit Airlines ceased operations",
        first_affected_flight_date=date(2026, 5, 2),
        date_status="confirmed",
        affected_codes=("NK",),
        partial_month="2026-05",
        note=(
            "Spirit has almost no May 2026 flights and none afterwards. Totals and rankings "
            "after this date cover a different set of carriers."
        ),
        source="https://www.opb.org/article/2026/05/02/spirit-airlines-says-it-will-cease-operations/",
    ),
    StructuralBreak(
        id="section_511b_reclassification",
        title="Section 511(b) delay-cause reclassification",
        first_affected_flight_date=date(2027, 1, 1),
        date_status="confirmed",
        note=(
            "Ten event types leave the Air Carrier cause for a new category. The rule takes "
            "effect 2027-02-01 and applies to flights from 2027-01-01, so CarrierDelay is not "
            "comparable across that date. Outside the current data window."
        ),
        source="https://www.federalregister.gov/d/2026-21058",
    ),
)

CAVEATS = (
    Caveat(
        id="weather_is_extreme_only",
        note="WeatherDelay covers extreme weather only; other weather is mixed into NASDelay.",
    ),
    Caveat(
        id="causes_self_reported",
        note="Delay causes are reported by the airlines themselves.",
    ),
    Caveat(
        id="domestic_nonstop_only",
        note="The data covers domestic nonstop flights only, including U.S. territories.",
    ),
    Caveat(
        id="diverted_have_no_arrival_delay",
        note=(
            "BTS leaves ArrDelay empty for diverted flights. They are counted separately and are "
            "neither on time nor severely delayed in the delay flags."
        ),
    ),
)
