import { records } from "../exports/table";
import type { Hub, RouteFile } from "../exports/types";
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

/** Airlines with flights on a route, or anywhere from the airport when no destination is given. Busiest first. */
export function carriersOn(route: RouteFile, destId: number | null): { carrier: string; n: number }[] {
  const flights = new Map<string, number>();
  for (const row of records(route.carriers)) {
    if (destId === null || row.dest_id === destId) flights.set(row.carrier, (flights.get(row.carrier) ?? 0) + row.n);
  }
  return [...flights].map(([carrier, n]) => ({ carrier, n })).sort((a, b) => b.n - a.n);
}

/**
 * The airline an estimate uses: the one asked for if it flies the route, otherwise the busiest there.
 * `missing` names an airline that was asked for but does not fly the route.
 */
export function carrierFor(route: RouteFile, destId: number, wanted: string | null): { carrier: string | null; missing: string | null } {
  const flown = carriersOn(route, destId);
  if (wanted !== null && flown.some((row) => row.carrier === wanted)) return { carrier: wanted, missing: null };
  return { carrier: flown[0]?.carrier ?? null, missing: wanted };
}

/** Whether a link names the same airport as both ends, by its current code or an older one. */
export const sameEnds = (hub: Hub, url: UrlState) => url.dest !== null && (url.dest === hub.iata || hub.aliases.includes(url.dest));
