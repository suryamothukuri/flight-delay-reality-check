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

/** Flights a rate is a share of. Canceled flights come back exactly from the rate, which has four decimals. */
export function basisOf(cell: Pick<HeatCell, "n" | "completed_n" | "cancel_rate">, metric: Metric): { n: number; of: string } {
  if (metric === "delay_15_rate") return { n: cell.completed_n, of: "completed flights" };
  if (metric === "cancel_rate") return { n: cell.n, of: "scheduled flights" };
  return { n: cell.completed_n + canceledIn(cell), of: "flights, diverted ones left out" };
}
export const canceledIn = (cell: Pick<HeatCell, "n" | "cancel_rate">) => Math.round((cell.cancel_rate ?? 0) * cell.n);

/** Flights a slot should have before it is named the best or worst. */
export const ENOUGH = 100;

/** Enough flights to show a rate, but too few to be named the best or worst. Drawn faded. */
export const isThin = (cell: HeatCell, metric: Metric) => !cell.low_sample && cell[metric] !== null && basisOf(cell, metric).n < ENOUGH;

export interface Extremes<T> {
  /** Slots with 30 or more flights and a rate. Others are never lowest or highest. */
  solid: number;
  /** Fewer than two slots have 100 flights, so these rest on slots with 30 or more. */
  rough: boolean;
  /** Missing unless at least two solid slots have different rates. */
  lowest?: { item: T; ties: number };
  highest?: { item: T; ties: number };
}

export function extremes<T extends { cell: HeatCell }>(items: readonly T[], metric: Metric): Extremes<T> {
  const solid = items.filter(({ cell }) => !cell.low_sample && cell[metric] !== null);
  const plenty = solid.filter(({ cell }) => basisOf(cell, metric).n >= ENOUGH);
  const rough = plenty.length < 2;
  const ranked = rough ? solid : plenty;
  const rates = ranked.map(({ cell }) => cell[metric]!);
  const [low, high] = [Math.min(...rates), Math.max(...rates)];
  if (ranked.length < 2 || low === high) return { solid: solid.length, rough };
  const at = (rate: number) => {
    const same = ranked.filter(({ cell }) => cell[metric] === rate);
    return { item: same[0]!, ties: same.length - 1 };
  };
  return { solid: solid.length, rough, lowest: at(low), highest: at(high) };
}
