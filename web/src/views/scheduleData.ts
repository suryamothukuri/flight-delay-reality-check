import { signedMinutes } from "../lib/format";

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
