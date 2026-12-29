import { minutes, signedMinutes } from "../lib/format";

/** Start and end, in minutes. */
export type Span = [number, number];

/** The export calculates each change before rounding, so a change is never read off two rounded averages. */
export const spanFrom = (start: number, change: number | null): Span | null => (change === null ? null : [start, start + change]);

/** Axis values with 0 always inside. The markers get extra room from the CSS, in pixels. */
export function minuteRange(spans: readonly (Span | null)[]): Span {
  const every = spans.flatMap((span) => span ?? []);
  return [Math.min(0, ...every) - 0.5, Math.max(0, ...every) + 0.5];
}

/** Whether the change printed differs from what the two printed averages suggest: 122.4 → 122.2 is −0.1. */
export const looksOff = (before: number, after: number, change: number | null) =>
  change !== null && Math.abs(Number(after.toFixed(1)) - Number(before.toFixed(1)) - Number(change.toFixed(1))) > 0.05;

/** "122.4 → 122.2 min (−0.1)". */
export const yearToYear = (before: number, after: number, change: number | null) =>
  `${before.toFixed(1)} → ${after.toFixed(1)} min${change === null ? "" : ` (${signedMinutes(change)})`}`;

export interface ScheduleRow {
  name: string;
  sched: Span | null;
  actual: Span | null;
}

const grew = (span: Span) => span[1] - span[0];
/** A row counts as padded when its schedule grew by this many minutes more than its flights did. */
const PADDED = 1;

const upper = (text: string) => text.replace(/^./, (first) => first.toUpperCase());

/** "American added 3.7 minutes to its schedule, while its flights took only 0.8 minutes longer." */
function told(who: string, its: "its" | "their", { sched, actual }: ScheduleRow): string {
  const [s, a] = [grew(sched!), grew(actual!)];
  const size = (value: number) => {
    const text = minutes(Math.abs(value), 1);
    return `${text} ${text === "1.0" ? "minute" : "minutes"}`;
  };
  const none = (value: number) => Number(value.toFixed(1)) === 0;
  const plan = none(s) ? `left ${its} schedule unchanged` : s > 0 ? `added ${size(s)} to ${its} schedule` : `cut ${size(s)} from ${its} schedule`;
  const flown = none(a) ? "took no longer" : a > 0 ? `took ${s > a ? "only " : ""}${size(a)} longer` : `took ${size(a)} less`;
  return `${who} ${plan}, while ${its} flights ${flown}.`;
}

/** Answers "did they pad?" from exactly the rows listed under it. `route` is the row searched for, if it is listed. */
export function paddingAnswer(rows: readonly ScheduleRow[], kind: "airlines" | "routes", matched: boolean, route?: ScheduleRow): string {
  /** Minutes added beyond what the flights needed. A schedule that did not grow added none, however short the flights got. */
  const pad = (row: ScheduleRow) => (Number(grew(row.sched!).toFixed(1)) > 0 ? Number((grew(row.sched!) - grew(row.actual!)).toFixed(1)) : 0);
  if (route?.sched && route.actual) {
    const extra = pad(route);
    const who = `${matched ? "with the same airlines and months, " : ""}airlines on ${route.name}`;
    return `${extra >= PADDED ? "Yes." : extra > 0 ? "Barely." : "No."} ${upper(told(who, "their", route))}`;
  }
  const known = rows.filter((row) => row.sched && row.actual);
  if (!known.length) return "";
  const air = kind === "airlines";
  const scope = !matched ? (air ? "over all flights, " : "") : air ? "on the same routes and months, " : "with the same airlines and months, ";
  const padded = known.filter((row) => pad(row) >= PADDED).length;
  if (!padded) return `No. ${upper(`${scope}no ${air ? "airline" : "route listed here"} added a full minute more than its flights needed.`)}`;
  const share = padded === known.length ? `all ${padded}` : `${padded} of ${known.length}`;
  const most = known.reduce((best, row) => (pad(row) > pad(best) ? row : best));
  const lead = `${padded === known.length ? "Yes." : "Some did."} ${upper(`${scope}${share} ${air ? "airlines" : "routes listed here"} added at least a minute more than ${padded === 1 ? "its" : "their"} flights needed.`)}`;
  return `${lead} ${air ? told(most.name, "its", most) : told(`On ${most.name}, airlines`, "their", most)}`;
}
