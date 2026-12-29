import { CARRIERS } from "../lib/carriers";
import { hourLabel, monthName, weekdayName, windowInfo } from "../lib/time";
import type { PlaceIndex } from "./places";
import { STATES } from "./states";
import type { ParsedQuery } from "./types";

/** How a question was read, in parts: the trip, then weekday, time, month and airline. */
export function describeQuery(query: ParsedQuery, places: PlaceIndex): string[] {
  const name = (iata: string) => `${places.byCode.get(iata)?.municipality ?? ""} ${iata}`.trim();
  const to = query.dest ? name(query.dest.iata) : query.state && STATES[query.state];
  return [
    query.origin && to ? `${name(query.origin.iata)} to ${to}` : query.origin ? `From ${name(query.origin.iata)}` : to && `Into ${to}`,
    query.weekday && weekdayName(query.weekday),
    query.window && (query.hourIsRepresentative ? windowInfo(query.window).hours : hourLabel(query.hour!)),
    query.month && monthName(query.month),
    query.carrier && CARRIERS[query.carrier],
  ].filter(Boolean) as string[];
}
