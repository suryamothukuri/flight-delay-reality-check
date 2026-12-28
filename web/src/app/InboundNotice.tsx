import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { AirportsFile } from "../exports/types";
import { count } from "../lib/format";
import type { Airport } from "../query/places";
import { Status } from "../ui/Status";
import { navigate, type UrlState } from "./urlState";

interface Props {
  airports: AirportsFile;
  origin: Airport | null;
  dest: Airport | null;
  url: UrlState;
}

/** Shown when there is no departures file to use: an origin outside the Top 50, or no origin. */
export function InboundNotice({ airports, origin, dest, url }: Props) {
  const target = origin ?? dest;
  const file = useFile(target ? "padding_trends.json" : null);
  if (!target || (url.origin && !origin)) {
    return (
      <section className="notice">
        <h1>We don't know an airport called {url.origin ?? url.dest}</h1>
        <p>Try a city name or a three-letter code. This data covers U.S. domestic airports only.</p>
        <button type="button" className="quiet" onClick={() => navigate({ origin: null, dest: null })}>Show all airports</button>
      </section>
    );
  }
  const hubs = new Map(airports.airports.map((hub) => [hub.airport_id, hub]));
  const inbound = file.data
    ? records(file.data.routes)
        .filter((row) => row.dest_id === target.airport_id && hubs.has(row.origin_id))
        .map((row) => ({ hub: hubs.get(row.origin_id)!, n: row.n_2025 + row.n_2026 }))
        .sort((a, b) => b.n - a.n)
        .slice(0, 8)
    : [];
  return (
    <section className="notice">
      {origin ? (
        <>
          <h1>Departures from {origin.municipality} are not covered</h1>
          <p>
            {origin.aliases ? (
              <>
                <b className="mono">{origin.aliases}</b> became <b className="mono">{origin.iata}</b> on August 1, 2026. It ranks 53rd by
                departures, and we cover flights from the 50 busiest airports. Flights into {origin.iata} are covered.
              </>
            ) : (
              <><b className="mono">{origin.iata}</b> is outside the 50 busiest airports we cover as starting points. Flights into it are covered.</>
            )}
          </p>
        </>
      ) : (
        <>
          <h1>Where are you flying to {target.municipality} from?</h1>
          <p>Add a starting airport to the search, or pick one of the busiest routes into <b className="mono">{target.iata}</b>.</p>
        </>
      )}
      {!file.data ? (
        <Status file={file} name="padding_trends.json" what="Routes" />
      ) : inbound.length ? (
        <>
          <h2>Busiest routes into {target.iata}</h2>
          <ul className="chips">
            {inbound.map(({ hub, n }) => (
              <li key={hub.iata}>
                <button type="button" className="quiet" onClick={() => navigate({ origin: hub.iata, dest: target.iata })}>
                  <b className="mono">{hub.iata}</b> {hub.municipality} <small>{count(n)} flights</small>
                </button>
              </li>
            ))}
          </ul>
          <p className="note">Flights with full timing records, January to October of 2025 and 2026.</p>
        </>
      ) : (
        <p>No route into {target.iata} has 1,000 flights in both years. Search for a route such as “Seattle to {target.iata}”.</p>
      )}
    </section>
  );
}
