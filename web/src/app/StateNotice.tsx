import { useEffect, useRef, useState, type ReactNode } from "react";
import { useFile } from "../exports/store";
import type { Hub } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, inWords } from "../lib/format";
import { monthName, weekdayName, windowInfo } from "../lib/time";
import { airportsIn, MIN_FLIGHTS, startsFor } from "../query/pickRoute";
import type { PlaceIndex } from "../query/places";
import { stateInWords, stateOf } from "../query/states";
import { Status } from "../ui/Status";
import { AirportChips } from "./AirportChips";
import { Hero } from "./Hero";
import { navigate, type UrlState } from "./urlState";

const FIRST = 6;
const STARTS = 8;

interface Props {
  places: PlaceIndex;
  state: string;
  /** Where the trip starts, or null if the search did not say. */
  hub: Hub | null;
  url: UrlState;
  /** How the search was read, shown above the title. */
  note: ReactNode;
  /** An airport was chosen. */
  onPick(iata: string): void;
}

/** What else was searched for. Choosing an airport keeps it. */
function kept({ month, weekday, window, carrier }: UrlState) {
  return [
    carrier && CARRIERS[carrier]!,
    weekday && weekdayName(weekday),
    window && windowInfo(window).hours,
    month && monthName(month),
  ].filter((part): part is string => !!part);
}

/** Shown when a search ends in a state or territory: which of its airports, or where from. */
export function StateNotice({ places, state, hub, url, note, onPick }: Props) {
  const index = useFile("route_index.json");
  const [all, setAll] = useState(false);
  const card = useRef<HTMLElement>(null);
  const name = stateInWords(state);
  const { enough, few } = hub && index.data ? airportsIn(state, hub.iata, index.data, places) : { enough: [], few: [] };
  const only = enough.length === 1 ? enough[0]!.airport.iata : null;
  useEffect(() => {
    // One airport leaves nothing to choose. A search goes there by itself; this is for links and "Switch to".
    if (only) navigate({ dest: only }, true);
  }, [only]);

  const showAll = () => {
    setAll(true);
    // The button is gone now, so the keyboard carries on from the first airport it added.
    requestAnimationFrame(() => card.current?.querySelectorAll<HTMLElement>(".chips button")[FIRST]?.focus());
  };
  const starts = index.data ? startsFor(state, index.data, places) : [];
  const startChips = (
    <AirportChips items={starts.slice(0, STARTS).map(({ airport, n }) => ({ iata: airport.iata, city: airport.municipality, n, pick: () => navigate({ origin: airport.iata }) }))} />
  );
  const scope = <p className="note">Scheduled flights{url.carrier && " on all airlines"}, January 2025 to October 2026. Routes under {MIN_FLIGHTS} flights are left out.</p>;
  const choices = kept(url);
  const keeps = choices.length > 0 && <p>Your search keeps {inWords(choices)}.</p>;

  if (!index.data || only) {
    return (
      <>
        <Hero title={hub ? `Where in ${name} are you flying to?` : `Where are you flying to ${name} from?`} note={note} />
        <section className="notice card" aria-label={`Airports in ${name}`}>
          <Status file={index} name="route_index.json" what="Routes" />
        </section>
      </>
    );
  }
  const nowhere = !places.airports.some((airport) => stateOf(airport) === state);
  if (!hub || !enough.length) {
    return (
      <>
        <Hero title={hub ? `No nonstop flights from ${hub.municipality} to ${name} in this data.` : `Where are you flying to ${name} from?`} note={note} />
        <section className="notice card" aria-label={`Routes into ${name}`}>
          {few.length > 0 && (
            <p>{inWords(few.map(({ airport, n }) => `${airport.municipality} (${airport.iata}) had ${count(n)} ${n === 1 ? "flight" : "flights"}`))}, too few to show.</p>
          )}
          {!hub && starts.length > 0 && <p>Add a starting airport to the search, or pick one of the busiest for {name}.</p>}
          {keeps}
          {starts.length > 0 ? (
            <>
              <h2>Busiest starting airports for {name}</h2>
              {startChips}
              {scope}
            </>
          ) : (
            <p>{nowhere ? `This data has no airport in ${name}.` : `None of the 50 airports has a nonstop route to ${name} with ${MIN_FLIGHTS} or more flights.`}</p>
          )}
          <button type="button" className="quiet" onClick={() => navigate({ dest: null })}>{hub ? `Show all of ${hub.iata}` : "Show all airports"}</button>
        </section>
      </>
    );
  }
  return (
    <>
      <Hero title={`Where in ${name} are you flying to?`} note={note} />
      <section className="notice card" aria-label={`Airports in ${name}`} ref={card}>
        <p>Pick an airport with nonstop flights from <b>{hub.iata}</b>, {hub.municipality}. {keeps && `Your search keeps ${inWords(choices)}.`}</p>
        <h2>Busiest routes to {name}</h2>
        <AirportChips items={(all ? enough : enough.slice(0, FIRST)).map(({ airport, n }) => ({ iata: airport.iata, city: airport.municipality, n, pick: () => onPick(airport.iata) }))} />
        {!all && enough.length > FIRST && <button type="button" className="link" onClick={showAll}>Show all {enough.length}</button>}
        {scope}
      </section>
    </>
  );
}
