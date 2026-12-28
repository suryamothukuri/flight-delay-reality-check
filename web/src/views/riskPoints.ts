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
