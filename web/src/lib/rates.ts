import type { CauseShares, Counts } from "../exports/types";

export const COUNT_FIELDS = [
  "n", "completed_n", "delayed_15_n", "severe_3hr_cancel_n",
  "cancelled_n", "diverted_n", "diverted_3hr_n", "diverted_unreached_n",
] as const satisfies readonly (keyof Counts)[];

export function sumCounts(rows: readonly Counts[]): Counts {
  const total: Counts = {
    n: 0, completed_n: 0, delayed_15_n: 0, severe_3hr_cancel_n: 0,
    cancelled_n: 0, diverted_n: 0, diverted_3hr_n: 0, diverted_unreached_n: 0,
  };
  for (const row of rows) for (const field of COUNT_FIELDS) total[field] += row[field];
  return total;
}

const ratio = (part: number, whole: number) => (whole > 0 ? part / whole : null);

export const lateRate = (c: Pick<Counts, "delayed_15_n" | "completed_n">) => ratio(c.delayed_15_n, c.completed_n);
export const cancelRate = (c: Pick<Counts, "cancelled_n" | "n">) => ratio(c.cancelled_n, c.n);

/** Flights that flew and arrived 3+ hours late. Canceled flights are counted separately. */
export const threeHourLateCount = (c: Pick<Counts, "severe_3hr_cancel_n" | "cancelled_n">) =>
  c.severe_3hr_cancel_n - c.cancelled_n;

/**
 * Share of COMPLETED flights arriving 3+ hours late, from raw counts.
 * Never severe_3hr_cancel_rate minus cancel_rate: the first leaves out diverted flights and the
 * second does not, so their denominators differ.
 */
export const threeHourLateRate = (c: Pick<Counts, "severe_3hr_cancel_n" | "cancelled_n" | "completed_n">) =>
  ratio(threeHourLateCount(c), c.completed_n);

export const CAUSES = [
  { key: "carrier_share", label: "Airline", color: "var(--cause-carrier)" },
  { key: "late_aircraft_share", label: "Late inbound aircraft", color: "var(--cause-late-aircraft)" },
  { key: "nas_share", label: "Air traffic system (NAS)", color: "var(--cause-nas)" },
  { key: "weather_share", label: "Extreme weather", color: "var(--cause-weather)" },
  { key: "security_share", label: "Security", color: "var(--cause-security)" },
] as const;
export type CauseKey = (typeof CAUSES)[number]["key"];

/** Combines cause shares across rows, weighted by each row's delay minutes. */
export function combineCauses(rows: readonly CauseShares[]): CauseShares {
  const cause_minutes = rows.reduce((sum, row) => sum + (row.cause_minutes ?? 0), 0);
  const share = (key: CauseKey) =>
    ratio(rows.reduce((sum, row) => sum + (row[key] ?? 0) * (row.cause_minutes ?? 0), 0), cause_minutes);
  return {
    cause_minutes,
    carrier_share: share("carrier_share"),
    late_aircraft_share: share("late_aircraft_share"),
    nas_share: share("nas_share"),
    weather_share: share("weather_share"),
    security_share: share("security_share"),
  };
}
