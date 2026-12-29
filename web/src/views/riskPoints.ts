import type { CalibrationRow, SliceRow } from "../exports/types";
import { percent } from "../lib/format";
import type { Factor } from "../model/risk";

/** The four choices a traveler can switch off, in the order shown. */
export const SWITCHES = ["departure_hour", "month", "carrier", "day_of_week"] as const;
export type Switch = (typeof SWITCHES)[number];

/** The chance with the switched-off factors at 0.0, the average 2025 flight. */
export function chance(intercept: number, factors: readonly Factor[], off: ReadonlySet<string>): number {
  const logOdds = factors.reduce((sum, factor) => (off.has(factor.feature) ? sum : sum + factor.logOdds), intercept);
  return 1 / (1 + Math.exp(-logOdds));
}

/** What one factor adds to the chance, on against off, with every other switch left as it is. In points. */
export function pointsFor(intercept: number, factors: readonly Factor[], off: ReadonlySet<string>, feature: string): number {
  const others = new Set(off);
  others.delete(feature);
  const on = chance(intercept, factors, others);
  return (on - chance(intercept, factors, others.add(feature))) * 100;
}

/** "about 12 points higher". */
export function pointsInWords(points: number): string {
  const size = Math.round(Math.abs(points));
  if (size === 0) return "under 1 point either way";
  return `about ${size} ${size === 1 ? "point" : "points"} ${points > 0 ? "higher" : "lower"}`;
}

/** "raises the odds (×1.13)". */
export function oddsInWords(logOdds: number): string {
  const times = Math.exp(logOdds).toFixed(2);
  return `${times === "1.00" ? "leaves the odds unchanged" : Number(times) > 1 ? "raises the odds" : "lowers the odds"} (×${times})`;
}

/** A prediction only counts as broken when it missed by a fifth of its own size and by at least 0.3 points. */
export const brokePattern = ({ mean_predicted_rate: guess, observed_rate: real }: Pick<SliceRow, "mean_predicted_rate" | "observed_rate">) =>
  Math.abs(real - guess) >= Math.max(0.2 * guess, 0.003);

type Group = Pick<CalibrationRow, "bin" | "mean_predicted_rate" | "observed_rate">;

/** One sentence on how far to trust the model, from its ten groups of flights, lowest predicted risk first. */
export function trustInWords(groups: readonly Group[], outcome: string): string {
  const rows = [...groups].sort((a, b) => a.bin - b.bin);
  const last = rows.at(-1);
  if (!last) return "";
  const ordered = rows.every((row, i) => i === 0 || row.observed_rate >= rows[i - 1]!.observed_rate);
  // Rounded first, so that a miss of exactly 2 points is not stored as 2.0000000000000004 and called 3.
  const furthest = Math.ceil(Number((Math.max(...rows.map((row) => Math.abs(row.observed_rate - row.mean_predicted_rate))) * 100).toFixed(6)));
  const start = ordered
    ? `Mostly: flights it called riskier really were ${outcome} more often, and each group landed within ${furthest} points of its prediction`
    : `Only partly: flights it called riskier were not always ${outcome} more often, and one group missed its prediction by ${furthest} points`;
  if (!brokePattern(last)) return `${start}.`;
  return `${start}, though it guessed too ${last.observed_rate > last.mean_predicted_rate ? "low" : "high"} for the riskiest flights (${percent(last.mean_predicted_rate)} predicted, ${percent(last.observed_rate)} happened).`;
}
