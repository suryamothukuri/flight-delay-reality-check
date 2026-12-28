"""Pydantic models for the JSON exports. Every file must validate before it is written.

Large tables are stored as ``{"columns": [...], "rows": [[...], ...]}`` so that field names are
not repeated on every row.
"""

from __future__ import annotations

import math
from typing import Any, ClassVar

from pydantic import BaseModel, ConfigDict, model_validator

COUNTS = (
    "n",
    "completed_n",
    "delayed_15_n",
    "severe_3hr_cancel_n",
    "cancelled_n",
    "diverted_n",
    "diverted_3hr_n",
    "diverted_unreached_n",
)
RATES = ("low_sample", "delay_15_rate", "severe_3hr_cancel_rate", "cancel_rate")
PERCENTILES = ("arr_delay_p50", "arr_delay_p90", "arr_delay_p95")
CAUSE_SHARES = (
    "carrier_share",
    "weather_share",
    "nas_share",
    "security_share",
    "late_aircraft_share",
)
CAUSES = ("causes_missing_n", "cause_minutes", *CAUSE_SHARES)
HEAT = ("n", "completed_n", "delayed_15_n", *RATES)


class Strict(BaseModel):
    """Base model: unknown fields are errors."""

    model_config = ConfigDict(extra="forbid")


class Table(Strict):
    """A columnar table. Subclasses fix the exact column list."""

    expected: ClassVar[tuple[str, ...]] = ()

    columns: list[str]
    rows: list[list[Any]]

    @model_validator(mode="after")
    def check(self) -> Table:
        """Check columns, row widths and value ranges."""
        if tuple(self.columns) != self.expected:
            raise ValueError(f"{type(self).__name__}: unexpected columns {self.columns}")
        for row in self.rows:
            if len(row) != len(self.columns):
                raise ValueError(f"{type(self).__name__}: row width {len(row)}")
            for name, value in zip(self.columns, row, strict=True):
                _check_value(name, value)
        return self

    def records(self) -> list[dict[str, Any]]:
        """Rows as dictionaries."""
        return [dict(zip(self.columns, row, strict=True)) for row in self.rows]


def _check_value(name: str, value: object) -> None:
    if value is None:
        return
    if not isinstance(value, str | int | float):
        raise ValueError(f"{name}: {value!r} is not a JSON scalar")
    if isinstance(value, float) and not math.isfinite(value):
        raise ValueError(f"{name}: {value!r} is not finite")
    if name.endswith(("_rate", "_share")) and not 0 <= value <= 1:
        raise ValueError(f"{name}: {value!r} is outside 0-1")
    if name.endswith("_pct") and not 0 <= value <= 100:
        raise ValueError(f"{name}: {value!r} is outside 0-100")
    if (name == "n" or name.endswith("_n")) and (not isinstance(value, int) or value < 0):
        raise ValueError(f"{name}: {value!r} is not a count")


# --- airports.json ---
class AirportMonths(Table):
    """Monthly trend for one airport."""

    expected = ("year_month", "n", "completed_n", *RATES)


class AirportLabels(Table):
    """Display details for every airport that appears in any export."""

    expected = (
        "airport_id", "iata", "aliases", "name", "municipality", "region", "iso_country",
        "lat", "lon",
    )  # fmt: skip


class Airport(Strict):
    """One Top 50 origin airport."""

    volume_rank: int
    airport_id: int
    iata: str
    aliases: list[str]
    name: str
    municipality: str | None
    region: str | None
    iso_country: str
    lat: float
    lon: float
    departures_n: int
    completed_n: int
    delay_15_rate: float
    severe_3hr_cancel_rate: float
    cancel_rate: float
    cancelled_n: int
    diverted_n: int
    diverted_3hr_n: int
    diverted_unreached_n: int
    top_dest_ids: list[int]
    monthly_trend: AirportMonths


class AirportsFile(Strict):
    """airports.json"""

    metadata: dict[str, Any]
    airports: list[Airport]
    airport_labels: AirportLabels


# --- national_rankings.json ---
class Overall(Table):
    """Whole-window results per carrier."""

    expected = (
        "carrier", "rank_delay_15", "months_active", "last_flight_date", "partial_window",
        *COUNTS, *RATES, *PERCENTILES, *CAUSES,
    )  # fmt: skip


class YearOverYear(Table):
    """January-October in both years. Changes are null when a carrier missed any month."""

    expected = (
        "carrier", "status", "months_2025", "months_2026",
        "n_2025", "n_2026", "delay_15_rate_2025", "delay_15_rate_2026",
        "severe_3hr_cancel_rate_2025", "severe_3hr_cancel_rate_2026",
        "cancel_rate_2025", "cancel_rate_2026",
        "delay_15_change", "severe_3hr_cancel_change", "cancel_change",
    )  # fmt: skip


class Monthly(Table):
    """Monthly results per carrier."""

    expected = ("year_month", "carrier", *COUNTS, *RATES)


class Matched(Table):
    """A carrier against all others in the same route, month and departure window."""

    expected = (
        "carrier", "rank_matched", "completed_n", "shared_completed_n", "n_shared_cells",
        "coverage_pct", "low_coverage", "self_competed_rate", "competitors_competed_rate",
        "matched_gap", "matched_gap_jan_oct_2025", "matched_gap_jan_oct_2026",
    )  # fmt: skip


class HeadToHead(Table):
    """Two carriers in the cells both fly, with the same weight on each side."""

    expected = (
        "carrier_a", "carrier_b", "routes_shared", "routes_won_a", "routes_won_b",
        "routes_won_a_pct", "matched_weight_n", "low_sample", "rate_a", "rate_b",
        "gap", "national_gap", "gap_jan_oct_2025", "gap_jan_oct_2026", "stable_reversal",
    )  # fmt: skip


_WINDOWED_PAIR = (
    "window", "carrier_a", "carrier_b", "routes_shared", "routes_won_a", "routes_won_b",
    "matched_weight_n", "low_sample", "rate_a", "rate_b", "gap", "overall_gap",
    "stable_reversal",
)  # fmt: skip


class HeadToHeadWindows(Table):
    """The same comparison, one row per pair and labeled time window."""

    expected = _WINDOWED_PAIR


class AirportHeadToHead(Table):
    """The same comparison for departures from one airport."""

    expected = ("airport_id", "iata", *_WINDOWED_PAIR)


class CarrierView(Strict):
    """All tables for one definition of carrier."""

    overall: Overall
    yoy: YearOverYear
    monthly: Monthly
    monthly_combined: Monthly
    matched: Matched
    head_to_head: HeadToHead


class NationalFile(Strict):
    """national_rankings.json"""

    metadata: dict[str, Any]
    totals: dict[str, int]
    marketing: CarrierView
    operating: CarrierView
    head_to_head_windows: HeadToHeadWindows
    airport_head_to_head: AirportHeadToHead


# --- routes/<IATA>.json ---
class Destinations(Table):
    """Destination labels."""

    expected = ("dest_id", "iata", "aliases", "municipality", "distance", "n")


class RouteCarriers(Table):
    """Route by carrier over the whole window."""

    expected = ("dest_id", "carrier", *COUNTS, *RATES, *PERCENTILES, *CAUSES)


class RouteSeasons(Table):
    """Route by carrier and season."""

    expected = ("dest_id", "carrier", "season", *COUNTS, *RATES, *PERCENTILES, *CAUSES)


class RouteMonths(Table):
    """Route by carrier and month."""

    expected = ("dest_id", "carrier", "year_month", *COUNTS, *RATES)


class RouteWindows(Table):
    """Route by carrier and scheduled departure window."""

    expected = ("dest_id", "carrier", "dep_window", *COUNTS, *RATES)


class RouteOperators(Table):
    """Which airline actually flew each marketing carrier's flights."""

    expected = (
        "dest_id", "carrier", "operating_carrier",
        "n", "completed_n", "low_sample", "delay_15_rate", "cancel_rate", "diverted_n",
    )  # fmt: skip


class RouteHeatmap(Table):
    """Route by weekday (1 = Monday) and departure window."""

    expected = ("dest_id", "weekday", "dep_window", *HEAT)


class OriginHeatmap(Table):
    """Airport by weekday (1 = Monday) and scheduled departure hour."""

    expected = ("weekday", "hour", *HEAT)


class RouteFile(Strict):
    """routes/<IATA>.json"""

    metadata: dict[str, Any]
    airport_id: int
    iata: str
    aliases: list[str]
    departures_n: int
    destinations: Destinations
    carriers: RouteCarriers
    operating_carriers: RouteOperators
    seasons: RouteSeasons
    months: RouteMonths
    windows: RouteWindows
    heatmap: RouteHeatmap
    origin_heatmap: OriginHeatmap


# --- domino_chains.json ---
CURVE = (
    "hour", "n", "completed_n", "low_sample", "delay_15_rate", "late_aircraft_min_share",
    "avg_late_aircraft_delay",
)  # fmt: skip


class HourlyCurve(Table):
    """Late-aircraft effect by scheduled departure hour."""

    expected = CURVE


class HubCurves(Table):
    """The same curve for the busiest airports."""

    expected = ("airport_id", "iata", *CURVE)


class ChainLeg(Strict):
    """One flight of an aircraft's day. Times are local to each airport.

    Ground minutes are the turn before this leg: planned (scheduled arrival to scheduled
    departure) and actual. Both are null on the first leg.
    """

    leg: int
    origin: str
    dest: str
    crs_dep: str
    crs_arr: str
    actual_dep: str
    actual_arr: str
    dep_delay: int
    arr_delay: int
    late_aircraft_delay: int
    sched_ground_minutes_before: int | None
    ground_minutes_before: int | None


class Chain(Strict):
    """One aircraft's day, without its tail number or exact date."""

    id: str
    kind: str
    operating_carrier: str
    year_month: str
    weekday: str
    legs: list[ChainLeg]


class DominoFile(Strict):
    """domino_chains.json"""

    metadata: dict[str, Any]
    hourly_curve: HourlyCurve
    hub_curves: HubCurves
    chains: list[Chain]


# --- padding_trends.json ---
PADDING = (
    "n_2025", "n_2026", "sched_2025", "sched_2026", "sched_change",
    "actual_2025", "actual_2026", "actual_change", "padding_change",
)  # fmt: skip


class PaddingRoutes(Table):
    """High-volume routes, January-October in both years."""

    expected = (
        "origin_id", "dest_id", *PADDING,
        "same_operator_n", "same_operator_sched_change", "same_operator_actual_change",
    )  # fmt: skip


class PaddingRouteCarriers(Table):
    """Carrier breakdown for the most-changed routes."""

    expected = ("origin_id", "dest_id", "carrier", "operating_carrier", "low_sample", *PADDING)


class PaddingCarriers(Table):
    """Carrier totals, raw and matched on route and calendar month."""

    expected = (
        "carrier", "status", *PADDING,
        "matched_weight_n", "matched_sched_change", "matched_actual_change",
    )  # fmt: skip


class PaddingFile(Strict):
    """padding_trends.json"""

    metadata: dict[str, Any]
    routes: PaddingRoutes
    top_route_carriers: PaddingRouteCarriers
    carriers: PaddingCarriers


# --- model_eval.json ---
_SCORES = (
    "n", "observed_rate", "mean_predicted_rate", "roc_auc", "pr_auc", "log_loss", "brier",
    "brier_skill",
)  # fmt: skip


class ModelMetrics(Table):
    """Scores on the 2026 test flights for every model fitted."""

    expected = (
        "target", "model", "features", "train_window", "train_n", *_SCORES,
        "log_loss_low", "log_loss_high", "brier_skill_low", "brier_skill_high",
    )  # fmt: skip


class ModelAblation(Table):
    """What each feature group adds, on its own and on top of the other group."""

    expected = (
        "target", "model", "group", "added", "roc_auc_gain", "pr_auc_gain", "log_loss_reduction",
        "brier_skill_gain", "brier_skill_gain_low", "brier_skill_gain_high",
    )  # fmt: skip


class ModelCalibration(Table):
    """Predicted against observed rates in quantile bins."""

    expected = (
        "target", "model", "bin", "lowest_rate", "highest_rate", "mean_predicted_rate",
        "observed_rate", "n",
    )  # fmt: skip


class ModelImportances(Table):
    """Loss of skill when a group of features is shuffled."""

    expected = (
        "target", "model", "group", "roc_auc_drop", "roc_auc_drop_sd", "log_loss_increase",
        "log_loss_increase_sd",
    )  # fmt: skip


class ModelSlices(Table):
    """Scores within parts of the test set."""

    expected = ("target", "model", "slice_type", "slice", "low_sample", *_SCORES)


class ModelTuning(Table):
    """Boosted-model settings tried on held-out weeks of the training year."""

    expected = ("target", "settings", "validation_n", "log_loss", "roc_auc", "chosen")


class BreakdownIntercept(Strict):
    """Starting point and distance term of one target's logistic model, in log-odds."""

    intercept: float
    distance_mean: float
    distance_scale: float
    distance_log_odds: float


class BreakdownContributions(Table):
    """Log-odds added by each category, relative to the average 2025 flight."""

    expected = ("target", "feature", "value", "train_n", "low_sample", "log_odds")


class RiskBreakdown(Strict):
    """Everything needed to recompute the logistic model's probability in the browser."""

    metadata: dict[str, Any]
    targets: dict[str, BreakdownIntercept]
    contributions: BreakdownContributions


class ModelEvalFile(Strict):
    """model_eval.json"""

    metadata: dict[str, Any]
    metrics: ModelMetrics
    ablation: ModelAblation
    calibration: ModelCalibration
    importances: ModelImportances
    slices: ModelSlices
    tuning: ModelTuning
    risk_breakdown: RiskBreakdown
