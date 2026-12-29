import { records } from "../exports/table";
import type { RiskBreakdown, RiskTarget } from "../exports/types";

/** A choice nobody made is null, and counts as the average 2025 flight (0.0). */
export interface Trip {
  carrier: string | null;
  originId: number;
  destId: number;
  month: number | null;
  weekday: number | null;
  hour: number | null;
  distance: number;
}

export interface Factor {
  feature: string;
  /** Null for a choice nobody made. */
  value: string | null;
  logOdds: number;
  /** False when 2025 had no such category, which then counts as average (0.0). */
  listed: boolean;
}

export interface RiskScore {
  probability: number;
  factors: Factor[];
}

const lookups = new WeakMap<object, Map<string, number>>();

function lookup(breakdown: RiskBreakdown): Map<string, number> {
  let map = lookups.get(breakdown);
  if (!map) {
    map = new Map(
      records(breakdown.contributions).map((row) => [`${row.target}|${row.feature}|${row.value}`, row.log_odds]),
    );
    lookups.set(breakdown, map);
  }
  return map;
}

/** Scores a trip with the exported logistic model (trained on 2025, centered on the average flight). */
export function scoreTrip(breakdown: RiskBreakdown, target: RiskTarget, trip: Trip): RiskScore {
  const scale = breakdown.targets[target];
  const values: [string, string | number | null][] = [
    ["carrier", trip.carrier],
    ["origin_airport_id", trip.originId],
    ["dest_airport_id", trip.destId],
    ["month", trip.month],
    ["day_of_week", trip.weekday],
    ["departure_hour", trip.hour],
  ];
  const map = lookup(breakdown);
  const factors: Factor[] = values.map(([feature, choice]) => {
    if (choice === null) return { feature, value: null, logOdds: 0, listed: true };
    const value = String(choice);
    const logOdds = map.get(`${target}|${feature}|${value}`);
    return { feature, value, logOdds: logOdds ?? 0, listed: logOdds !== undefined };
  });
  factors.push({
    feature: "distance",
    value: String(trip.distance),
    logOdds: (scale.distance_log_odds * (trip.distance - scale.distance_mean)) / scale.distance_scale,
    listed: true,
  });
  const logOdds = factors.reduce((sum, factor) => sum + factor.logOdds, scale.intercept);
  return { probability: 1 / (1 + Math.exp(-logOdds)), factors };
}
