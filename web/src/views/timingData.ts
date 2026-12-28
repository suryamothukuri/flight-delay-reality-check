import type { DepWindow, HeatCell } from "../exports/types";
import { hourLabel, WINDOWS } from "../lib/time";

export type Metric = "delay_15_rate" | "severe_3hr_cancel_rate" | "cancel_rate";

/** The day starts at 5 AM, like the export's departure windows. */
export const DAY = Array.from({ length: 24 }, (_, i) => (i + 5) % 24);

/** Splits the departure windows into those with flights and those without. */
export function splitWindows(used: ReadonlySet<DepWindow>) {
  return { shown: WINDOWS.filter((item) => used.has(item.id)), idle: WINDOWS.filter((item) => !used.has(item.id)) };
}

/** Hours without flights as ranges, in day order from 5 AM: "2 AM–5 AM", or "3 AM–4 AM" for one hour. */
export function idleHours(used: ReadonlySet<number>): string[] {
  const ranges: [number, number][] = [];
  DAY.forEach((hour, i) => {
    if (used.has(hour)) return;
    const last = ranges.at(-1);
    if (last && last[1] === i) last[1] = i + 1;
    else ranges.push([i, i + 1]);
  });
  return ranges.map(([start, end]) => `${hourLabel(DAY[start]!)}–${hourLabel(DAY[end % 24]!)}`);
}

export interface Extremes<T> {
  /** Slots with 30 or more flights and a rate. Only these can be lowest or highest. */
  solid: number;
  /** Missing unless at least two solid slots have different rates. */
  lowest?: { item: T; ties: number };
  highest?: { item: T; ties: number };
}

export function extremes<T extends { cell: HeatCell }>(items: readonly T[], metric: Metric): Extremes<T> {
  const solid = items.filter(({ cell }) => !cell.low_sample && cell[metric] !== null);
  const rates = solid.map(({ cell }) => cell[metric]!);
  const [low, high] = [Math.min(...rates), Math.max(...rates)];
  if (solid.length < 2 || low === high) return { solid: solid.length };
  const at = (rate: number) => {
    const same = solid.filter(({ cell }) => cell[metric] === rate);
    return { item: same[0]!, ties: same.length - 1 };
  };
  return { solid: solid.length, lowest: at(low), highest: at(high) };
}
