import { useMemo, useSyncExternalStore } from "react";
import type { DepWindow } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { WINDOWS, windowForHour } from "../lib/time";
import { STATES } from "../query/states";

export const VIEWS = [
  { id: "map", label: "Map" },
  { id: "ranking", label: "Fair ranking" },
  { id: "domino", label: "Domino ripple" },
  { id: "timing", label: "Timing" },
  { id: "schedule", label: "Schedule check" },
  { id: "risk", label: "Risk model" },
] as const;
export type ViewId = (typeof VIEWS)[number]["id"];

/** Everything a shared link carries. */
export interface UrlState {
  origin: string | null;
  dest: string | null;
  /** A state or territory, such as FL, while its airport is still to be chosen. Never together with `dest`. */
  state: string | null;
  view: ViewId;
  month: number | null;
  weekday: number | null;
  window: DepWindow | null;
  hour: number | null;
  carrier: string | null;
}

const between = (text: string | null, low: number, high: number) => {
  const value = text && /^\d{1,2}$/.test(text) ? Number(text) : NaN;
  return value >= low && value <= high ? value : null;
};
const airportCode = (text: string | null) =>
  text && /^[a-z]{3}$/i.test(text) ? text.toUpperCase() : null;

/** Reads a query string, ignoring anything malformed. */
export function readUrl(search: string): UrlState {
  const params = new URLSearchParams(search);
  const hour = between(params.get("hour"), 0, 23);
  const window = WINDOWS.find((item) => item.id === params.get("window"))?.id ?? null;
  const carrier = params.get("carrier");
  const dest = airportCode(params.get("dest"));
  const state = params.get("state")?.toUpperCase();
  return {
    origin: airportCode(params.get("origin")),
    dest,
    state: !dest && state && Object.hasOwn(STATES, state) ? state : null,
    view: VIEWS.find((view) => view.id === params.get("view"))?.id ?? "map",
    month: between(params.get("month"), 1, 12),
    weekday: between(params.get("day"), 1, 7),
    window: window ?? (hour === null ? null : windowForHour(hour)),
    hour,
    carrier: carrier && Object.hasOwn(CARRIERS, carrier) ? carrier : null,
  };
}

export function writeUrl(state: UrlState): string {
  const params = new URLSearchParams();
  const put = (name: string, value: string | number | null) => {
    if (value !== null) params.set(name, String(value));
  };
  put("origin", state.origin);
  put("dest", state.dest);
  put("state", state.state);
  if (state.view !== "map") put("view", state.view);
  put("month", state.month);
  put("day", state.weekday);
  put("window", state.window);
  put("hour", state.hour);
  put("carrier", state.carrier);
  const text = params.toString();
  return text ? `?${text}` : "";
}

const CHANGED = "flightcheck:url";
function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener("popstate", listener);
    window.removeEventListener(CHANGED, listener);
  };
}

/** `replace` leaves no step for the Back button, for moves nobody asked for. */
export function navigate(change: Partial<UrlState>, replace = false) {
  // Any choice of destination, "all of them" included, answers the question of where in a state.
  const settled = "dest" in change && !("state" in change) ? { state: null } : {};
  const next = writeUrl({ ...readUrl(window.location.search), ...change, ...settled });
  if (next === window.location.search) return;
  window.history[replace ? "replaceState" : "pushState"](null, "", `${window.location.pathname}${next}`);
  window.dispatchEvent(new Event(CHANGED));
}

export function useUrlState(): UrlState {
  const search = useSyncExternalStore(subscribe, () => window.location.search);
  return useMemo(() => readUrl(search), [search]);
}
