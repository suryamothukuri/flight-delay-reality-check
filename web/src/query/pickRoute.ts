import type { RouteIndex } from "../exports/types";
import type { Airport, PlaceIndex } from "./places";
import { stateOf } from "./states";
import type { ParsedQuery, Place } from "./types";

/** Routes with fewer flights are not offered, as everywhere else on the site. */
export const MIN_FLIGHTS = 30;
const total = (airlines: Record<string, number> | undefined) => Object.values(airlines ?? {}).reduce((sum, n) => sum + n, 0);

/** Whether a city with several airports was named on a trip with two ends. */
export const isAmbiguous = ({ origin, dest }: ParsedQuery) => !!origin && !!dest && origin.alternatives.length + dest.alternatives.length > 0;

/**
 * Settles which airports a trip between two cities means: of every pair that is flown nonstop, the busiest one.
 * An airline named in the search decides first, so "Southwest from Chicago" means Midway. Airports named as such have
 * no alternatives and stay as they are. The alternatives left are only those that fly to the other end.
 */
export function pickPair(query: ParsedQuery, index: RouteIndex | null): ParsedQuery {
  const { origin, dest, carrier } = query;
  if (!index || !origin || !dest || !isAmbiguous(query)) return query;
  const flown = (from: string, to: string) => {
    const airlines = from === to ? undefined : index[from]?.[to];
    return { own: (carrier && airlines?.[carrier]) || 0, all: total(airlines) };
  };
  const codes = (place: Place) => [place.iata, ...place.alternatives];
  const pairs = codes(origin)
    .flatMap((from) => codes(dest).map((to) => ({ from, to, ...flown(from, to) })))
    .filter((pair) => pair.all > 0)
    .sort((a, b) => b.own - a.own || b.all - a.all);
  const [best] = pairs;
  if (!best) return query;
  const pick = (place: Place, iata: string, others: string[]): Place =>
    place.alternatives.length ? { ...place, iata, alternatives: others, chosenBy: best.own ? "airline" : "busiest" } : place;
  return {
    ...query,
    origin: pick(origin, best.from, pairs.filter((pair) => pair.to === best.to && pair !== best).map((pair) => pair.from)),
    dest: pick(dest, best.to, pairs.filter((pair) => pair.from === best.from && pair !== best).map((pair) => pair.to)),
  };
}

/** Airports in a state with nonstop flights from an airport, busiest first. `few` holds those under 30 flights. */
export function airportsIn(state: string, from: string, index: RouteIndex, places: PlaceIndex) {
  const all = Object.entries(index[from] ?? {})
    .flatMap(([iata, airlines]) => {
      const airport = places.byCode.get(iata);
      return airport && stateOf(airport) === state && total(airlines) > 0 ? [{ airport, n: total(airlines) }] : [];
    })
    .sort((a, b) => b.n - a.n);
  return { enough: all.filter((item) => item.n >= MIN_FLIGHTS), few: all.filter((item) => item.n < MIN_FLIGHTS) };
}

/** Starting airports with routes into a state, by their flights there. */
export function startsFor(state: string, index: RouteIndex, places: PlaceIndex): { airport: Airport; n: number }[] {
  return Object.keys(index)
    .map((from) => ({ airport: places.byCode.get(from)!, n: airportsIn(state, from, index, places).enough.reduce((sum, item) => sum + item.n, 0) }))
    .filter((item) => item.n > 0)
    .sort((a, b) => b.n - a.n);
}

/**
 * Settles where a trip to a state starts: of a city's airports, the one with the most flights there on the airline named,
 * then on any. If a single airport in the state has enough flights, the trip goes straight to it.
 */
function pickState(query: ParsedQuery, index: RouteIndex | null, places: PlaceIndex): ParsedQuery {
  const { origin, state, carrier } = query;
  if (!index || !origin || !state) return query;
  const options = [origin.iata, ...origin.alternatives]
    .map((from) => {
      const { enough } = airportsIn(state, from, index, places);
      const own = carrier ? enough.reduce((sum, { airport }) => sum + (index[from]![airport.iata]![carrier] ?? 0), 0) : 0;
      return { from, enough, own, all: enough.reduce((sum, item) => sum + item.n, 0) };
    })
    .filter((option) => option.all > 0)
    .sort((a, b) => b.own - a.own || b.all - a.all);
  const [best, ...others] = options;
  if (!best) return { ...query, origin: { ...origin, alternatives: [] } };
  const only = best.enough.length === 1 ? best.enough[0]!.airport.iata : null;
  const alternatives = others.map((option) => option.from).filter((from) => !only || total(index[from]?.[only]) > 0);
  const picked: ParsedQuery = {
    ...query,
    origin: origin.alternatives.length ? { ...origin, iata: best.from, alternatives, chosenBy: best.own ? "airline" : "busiest" } : origin,
  };
  if (!only) return picked;
  delete picked.state;
  return { ...picked, dest: { iata: only, alternatives: [] } };
}

/** Whether the route index can say more about a search. */
export const needsIndex = (query: ParsedQuery) => isAmbiguous(query) || !!(query.state && query.origin);
export const settle = (query: ParsedQuery, index: RouteIndex | null, places: PlaceIndex) =>
  query.state ? pickState(query, index, places) : pickPair(query, index);
