import { records } from "../exports/table";
import type { RouteFile } from "../exports/types";
import { monthName, weekdayName, windowInfo } from "../lib/time";
import type { UrlState } from "./urlState";

export interface Observed {
  label: string;
  completed: number;
  late: number;
}

/**
 * The record for the chosen month, and separately for the chosen weekday and time of day.
 * The export has no month-by-weekday cells, so the two are never combined into one number.
 */
export function observedFor(route: RouteFile, destId: number | null, url: UrlState): Observed[] {
  const found: Observed[] = [];
  const total = (label: string, rows: { completed_n: number; delayed_15_n: number }[]) =>
    found.push({
      label,
      completed: rows.reduce((sum, row) => sum + row.completed_n, 0),
      late: rows.reduce((sum, row) => sum + row.delayed_15_n, 0),
    });
  const here = (row: { dest_id: number }) => destId === null || row.dest_id === destId;

  if (url.month !== null) {
    const suffix = `-${String(url.month).padStart(2, "0")}`;
    total(monthName(url.month), records(route.months).filter((row) => here(row) && row.year_month.endsWith(suffix)));
  }
  if (url.weekday !== null || url.window !== null) {
    const day = url.weekday === null ? "All days" : `${weekdayName(url.weekday)}s`;
    const label = url.window === null ? day : `${day}, ${windowInfo(url.window).hours}`;
    total(
      label,
      records(route.heatmap).filter(
        (row) =>
          here(row) &&
          (url.weekday === null || row.weekday === url.weekday) &&
          (url.window === null || row.dep_window === url.window),
      ),
    );
  }
  return found;
}

/** The airline with the most flights on a route, used when none was chosen. */
export function busiestCarrier(route: RouteFile, destId: number): string | null {
  const rows = records(route.carriers).filter((row) => row.dest_id === destId);
  return rows.reduce((best, row) => (best === null || row.n > best.n ? row : best), null as (typeof rows)[0] | null)?.carrier ?? null;
}
