import type { AirportLabel, Chain, HourPoint, Leg } from "../exports/types";
import { CARRIERS } from "../lib/carriers";

/**
 * Axis marks from 0 to at least 15% above the highest value, in at most five even steps:
 * 15.1 gives 0 to 20 and 17.5 gives 0 to 25.
 */
export function axisTicks(highest: number): number[] {
  const goal = Math.max(highest, 1e-6) * 1.15;
  const unit = 10 ** Math.floor(Math.log10(goal / 5));
  const step = [1, 2, 5, 10].map((size) => size * unit).find((size) => goal / size <= 5)!;
  const steps = Math.ceil(goal / step - 1e-9);
  return Array.from({ length: steps + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}

/** Finds an airport by its current code, or by one it no longer uses. */
export function cityFinder(labels: readonly AirportLabel[]) {
  const cities = new Map(labels.flatMap((label) => [label.iata, ...label.aliases.split(",").filter(Boolean)].map((code) => [code, label.municipality])));
  return (code: string) => cities.get(code) ?? code;
}

/** Whether one of an airport's codes, old ones included, is on this aircraft's day. */
const visits = (chain: Pick<Chain, "legs">, codes: readonly string[]) => chain.legs.some((leg) => codes.includes(leg.origin) || codes.includes(leg.dest));

/** The example day to open on: one that visits the starting airport, or else the destination, or else the first. */
export function openingChain<Day extends Pick<Chain, "legs">>(chains: readonly Day[], origin: readonly string[], dest: readonly string[]): Day {
  return chains.find((chain) => visits(chain, origin)) ?? chains.find((chain) => visits(chain, dest)) ?? chains[0]!;
}

/** How the day shown relates to the airports searched for. Empty when none were. */
export function chainNote(chains: readonly Pick<Chain, "legs">[], shown: Pick<Chain, "legs">, searched: readonly { codes: string[]; label: string }[], city: (code: string) => string): string {
  if (!searched.length) return "";
  const on = searched.filter(({ codes }) => visits(shown, codes));
  if (on.length) return `This aircraft stopped at ${on.map((item) => item.label).join(" and ")} that day.`;
  const start = shown.legs[0]!.origin;
  const none = !chains.some((chain) => searched.some(({ codes }) => visits(chain, codes)));
  return `${none ? `None of our ${chains.length} example days visits` : "This example day does not visit"} ${searched.map((item) => item.label).join(" or ")}. This example shows an aircraft that started in ${city(start)} (${start}).`;
}

const clock = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const DAY = 24 * 60;

/** Which of a leg's four local times fall on the day after the first flight. */
export function nextDay(leg: Pick<Leg, "crs_dep" | "crs_arr" | "dep_delay" | "arr_delay">) {
  const dep = clock(leg.crs_dep);
  // A short flight west can land at an earlier clock time. Hours earlier means past midnight.
  const arr = clock(leg.crs_arr) + (clock(leg.crs_arr) < dep - 180 ? DAY : 0);
  return {
    crs_dep: false,
    crs_arr: arr >= DAY,
    actual_dep: dep + leg.dep_delay >= DAY,
    actual_arr: arr + leg.arr_delay >= DAY,
  };
}

export const delayWords = (value: number) => (value > 0 ? `${value} min late` : value < 0 ? `${-value} min early` : "on time");

/** The minutes blamed on the inbound aircraft, beside how late that aircraft really was. */
export const blamedWords = (leg: Pick<Leg, "late_aircraft_delay">, before: Pick<Leg, "arr_delay"> | undefined) =>
  before ? `Blamed ${leg.late_aircraft_delay} min, plane was ${delayWords(before.arr_delay)}` : "First flight of the day";

/** Operators that sell no tickets of their own, such as SkyWest. */
export const isRegional = (operator: string) => !(operator in CARRIERS) && !["AS", "HA"].includes(operator);

/** Airports on these legs shown by a code they no longer use. */
export function oldCodes(legs: readonly Pick<Leg, "origin" | "dest">[], labels: readonly AirportLabel[]) {
  const used = new Set(legs.flatMap((leg) => [leg.origin, leg.dest]));
  return labels.flatMap((airport) =>
    airport.aliases.split(",").filter((code) => used.has(code)).map((code) => ({ code, now: airport.iata, city: airport.municipality })));
}

/** The chart covers departures scheduled from 5:00 AM to 10:59 PM. */
export const inChart = (point: Pick<HourPoint, "hour">) => point.hour >= 5 && point.hour <= 22;

/** Every point that prints the same as the highest one, in order: ORD shows 15.1 at both 5 PM and 7 PM. */
export function tiedPeaks<Point>(points: readonly Point[], value: (point: Point) => number | null, words: (value: number) => string): Point[] {
  const values = points.flatMap((point) => value(point) ?? []);
  if (!values.length) return [];
  const highest = words(Math.max(...values));
  return points.filter((point) => {
    const own = value(point);
    return own !== null && words(own) === highest;
  });
}

/** One label over each peak, or one label for all of them, centered, when they would run into each other. */
export function peakLabels(spots: readonly number[], widthOf: (peaks: number) => number, [left, right]: readonly [number, number]) {
  const crowded = spots.some((spot, i) => i > 0 && spot - spots[i - 1]! < widthOf(1) + 12);
  const groups = crowded ? [spots.map((_, i) => i)] : spots.map((_, i) => [i]);
  return groups.map((peaks) => {
    const half = widthOf(peaks.length) / 2;
    const center = (spots[peaks[0]!]! + spots[peaks.at(-1)!]!) / 2;
    return { peaks, x: Math.max(left + half, Math.min(right - half, center)) };
  });
}

/** Flights in the hours the chart leaves out, and any of those hours that beats the chart's highest one. */
export function overnight<Metric extends "avg_late_aircraft_delay" | "late_aircraft_min_share" | "delay_15_rate">(
  points: Pick<HourPoint, "hour" | "n" | "low_sample" | Metric>[],
  metric: Metric,
) {
  const value = (point: (typeof points)[number]) => Number(point[metric] ?? 0);
  const left = points.filter((point) => !inChart(point));
  const peak = Math.max(...points.filter(inChart).map(value));
  const higher = left.filter((point) => !point.low_sample && value(point) > peak).sort((a, b) => value(b) - value(a))[0];
  return { flights: left.reduce((sum, point) => sum + point.n, 0), higher };
}
