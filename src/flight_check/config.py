"""Project paths, locked scope, canonical buckets and documented data caveats."""

from __future__ import annotations

import re
from datetime import date
from pathlib import Path
from typing import NamedTuple

from pydantic import BaseModel, ConfigDict

# --- Paths (resolved from the repo root; the package is used as an editable install) ---
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = PROJECT_ROOT / "data"
RAW_DIR = DATA_DIR / "raw"
PROCESSED_DIR = DATA_DIR / "processed"
DB_PATH = DATA_DIR / "flight_check.duckdb"
EXPORTS_DIR = DATA_DIR / "exports"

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

# Plausible scheduled durations, applied when querying (see cleaning.is_plausible_schedule).
# The low end is relative to the route: a flat speed floor would drop normal short flights.
CRS_ELAPSED_MAX_MINUTES = 800
CRS_IMPLIED_MPH_MAX = 650
CRS_ROUTE_MEDIAN_MAX_RATIO = 3.0

# Year-over-year comparisons use the months present in both years, so holidays never fall on
# one side only.
YOY_YEARS = (2025, 2026)
YOY_MONTHS = (1, 10)

# Hawaiian is folded into Alaska because BTS files stop separating them on 2026-01-01.
CARRIER_GROUPS = {"AS": "AS+HA", "HA": "AS+HA"}
CARRIER_NAMES = {
    "AA": "American",
    "AS": "Alaska",
    "AS+HA": "Alaska + Hawaiian",
    "B6": "JetBlue",
    "DL": "Delta",
    "F9": "Frontier",
    "G4": "Allegiant",
    "HA": "Hawaiian",
    "NK": "Spirit",
    "UA": "United",
    "WN": "Southwest",
    "9E": "Endeavor Air",
    "C5": "CommuteAir",
    "G7": "GoJet",
    "MQ": "Envoy Air",
    "OH": "PSA Airlines",
    "OO": "SkyWest",
    "PT": "Piedmont",
    "QX": "Horizon Air",
    "YV": "Mesa",
    "YX": "Republic",
    "ZW": "Air Wisconsin",
}

# A matched gap resting on less than this share of a carrier's flights is not ranked.
MATCHED_MIN_COVERAGE_PCT = 20.0
# A head-to-head reversal is only marked stable above these sizes, and if both years agree.
REVERSAL_MIN_ROUTES = 3
REVERSAL_MIN_FLIGHTS = 3_000
REVERSAL_MIN_GAP = 0.005  # half a percentage point, on both sides and in every period
# Airport pairs are listed from this size; stable_reversal still needs the larger one above.
AIRPORT_PAIR_MIN_FLIGHTS = 1_000

HUB_CURVE_COUNT = 5
TOP_DESTINATIONS = 10
PADDING_MIN_FLIGHTS = 1_000  # completed flights per route in each year's window
PADDING_TOP_ROUTES = 25  # routes per direction of change that get a carrier breakdown
MAX_EXPORT_FILE_BYTES = 3_000_000
MODEL_EVAL_NAME = "model_eval.json"  # written by train_models.py, kept by build_exports.py

# Aircraft chains. Local clocks jump on DST dates and across the date line, so both are skipped.
DST_TRANSITION_DATES = (date(2025, 3, 9), date(2025, 11, 2), date(2026, 3, 8))
DATE_LINE_ISO_COUNTRIES = ("GU", "MP", "AS")
CHAIN_LEGS = (4, 6)
CHAIN_MIN_GROUND_MINUTES = 15
# No airline plans a turn this short, so a shorter one means the aircraft was swapped that day.
CHAIN_MIN_SCHED_GROUND_MINUTES = 20
CHAIN_LATEST_START_MINUTE = 10 * 60
CHAIN_MAX_STEP_MINUTES = 90
SNOWBALL_MIN_FINAL_DELAY = 60
SNOWBALL_CHAINS = 4
RECOVERY_CHAINS = 3

# --- Booking-time models (Phase 2) ---
MODEL_TRAIN_YEAR = 2025
MODEL_TEST_YEAR = 2026  # January-October: November and December 2026 are not published yet
MODEL_SEED = 20_250_101
# Every fifth ISO week of the training year is held out to choose boosted-model settings.
MODEL_VALIDATION_WEEK = (5, 2)  # week % 5 == 2
MODEL_MAX_CATEGORIES = 255  # scikit-learn's limit per feature, including the "other" group
CALIBRATION_BINS = 10
IMPORTANCE_ROWS = 200_000
IMPORTANCE_REPEATS = 5
BOOTSTRAP_RESAMPLES = 1_000
MODEL_DUCKDB_MEMORY = "1500MB"

# BTS treats these as domestic; OurAirports gives each territory its own ISO country code.
DOMESTIC_ISO_COUNTRIES = ("US", "PR", "VI", "GU", "AS", "MP")

# Retired airport codes still present in older BTS months, mapped to the code OurAirports uses.
# Only for looking up airport metadata: group and rank by DOT airport ID, which never changed.
HISTORICAL_IATA_ALIASES = {"PBI": "DJT"}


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
    affected_codes: tuple[str, ...] = ()
    partial_month: str | None = None
    note: str
    source: str


class ExclusionWindow(BaseModel):
    """Flights to leave out of one analysis because a field is unreliable. Dates are inclusive."""

    model_config = ConfigDict(frozen=True)

    id: str
    operating_airline: str
    start: date
    end: date
    flights: int
    note: str


class Caveat(BaseModel):
    """A standing limitation of the source data."""

    model_config = ConfigDict(frozen=True)

    id: str
    note: str


STRUCTURAL_BREAKS = (
    StructuralBreak(
        id="hawaiian_code_to_alaska",
        title="Hawaiian flights move from HA to AS",
        first_affected_flight_date=date(2026, 1, 1),
        affected_codes=("HA", "AS"),
        note=(
            "BTS files list Hawaiian flights as HA through 2025-12-31 (6,705 flights that month) "
            "and as AS from 2026-01-01, in both airline columns. The date comes from our audit of "
            "the files. The linked article covers a later public step: Hawaiian flight numbers "
            "switched from the HA to the AS code on 2026-04-22."
        ),
        source="https://onemileatatime.com/news/hawaiian-ha-code-retired-replaced/",
    ),
    StructuralBreak(
        id="spirit_shutdown",
        title="Spirit Airlines ceased operations",
        first_affected_flight_date=date(2026, 5, 2),
        affected_codes=("NK",),
        partial_month="2026-05",
        note=(
            "Spirit's last BTS rows are for 2026-05-01 (354 flights, 50 cancelled). Flights it "
            "had scheduled after that are absent, not reported as cancelled, so its cancellation "
            "rate does not show the shutdown. Later totals and rankings cover a "
            "different set of carriers."
        ),
        source="https://www.opb.org/article/2026/05/02/spirit-airlines-says-it-will-cease-operations/",
    ),
    StructuralBreak(
        id="section_511b_reclassification",
        title="Section 511(b) delay-cause reclassification",
        first_affected_flight_date=date(2027, 1, 1),
        note=(
            "Ten event types leave the Air Carrier cause for a new category. The rule takes "
            "effect 2027-02-01 and applies to flights from 2027-01-01, so CarrierDelay is not "
            "comparable across that date. Outside the current data window."
        ),
        source="https://www.federalregister.gov/d/2026-21058",
    ),
)

# Tail-number problems only: these flights stay in every delay and cancellation statistic.
AIRCRAFT_CHAIN_EXCLUSIONS = (
    ExclusionWindow(
        id="hawaiian_tail_collision",
        operating_airline="AS",
        start=date(2026, 1, 1),
        end=date(2026, 4, 21),
        flights=97_252,
        note=(
            "Hawaiian aircraft are reported with an AS suffix in place of HA, which clashes "
            "with real Alaska aircraft, so one tail number can cover two planes. All AS-operated "
            "flights in the window are excluded from single-aircraft chains."
        ),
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
