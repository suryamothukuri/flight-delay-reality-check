import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { AirportsFile, Counts, SiteFile } from "../exports/types";
import { count, percent } from "../lib/format";
import { combineCauses, sumCounts } from "../lib/rates";
import { createLocalParser } from "../query/localParser";
import { buildPlaceIndex, type Airport, type PlaceIndex } from "../query/places";
import type { ParsedQuery } from "../query/types";
import { CauseBar } from "../ui/CauseBar";
import { CommandBar } from "../ui/CommandBar";
import { DetailDrawer } from "../ui/DetailDrawer";
import { Status } from "../ui/Status";
import { InboundNotice } from "./InboundNotice";
import { Readouts } from "./Readouts";
import { TripLine } from "./TripLine";
import type { Detail, ViewProps } from "./types";
import { navigate, useUrlState, VIEWS, type ViewId } from "./urlState";

const VIEW_COMPONENTS: Record<ViewId, React.ComponentType<ViewProps>> = {
  map: lazy(() => import("../views/MapView")),
  ranking: lazy(() => import("../views/RankingView")),
  domino: lazy(() => import("../views/DominoView")),
  timing: lazy(() => import("../views/TimingView")),
  schedule: lazy(() => import("../views/ScheduleView")),
  risk: lazy(() => import("../views/RiskView")),
};
const Receipts = lazy(() => import("../ui/Receipts"));

/** Shows a reload prompt if a view fails, instead of a blank page. */
class ViewBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="status" role="alert">
        <p>This view did not load. Check your connection, then reload.</p>
        <button type="button" className="quiet" onClick={() => window.location.reload()}>Reload</button>
      </div>
    );
  }
}

function Tabs({ view }: { view: ViewId }) {
  const list = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (VIEWS.findIndex((item) => item.id === view) + step + VIEWS.length) % VIEWS.length;
    navigate({ view: VIEWS[next]!.id });
    (list.current?.children[next] as HTMLElement | undefined)?.focus();
  };
  useEffect(() => {
    // Not scrollIntoView: Chrome would then start Tab-key navigation here and skip the search box.
    const strip = list.current;
    const tab = strip?.querySelector<HTMLElement>("[aria-selected=true]");
    if (!strip || !tab) return;
    const left = tab.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft) strip.scrollLeft = left;
    else if (left + tab.offsetWidth > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = left + tab.offsetWidth - strip.clientWidth;
  }, [view]);
  return (
    <div className="tabs" role="tablist" aria-label="Views" ref={list} onKeyDown={onKeyDown}>
      {VIEWS.map((item) => (
        <button
          key={item.id}
          type="button"
          role="tab"
          id={`tab-${item.id}`}
          aria-selected={item.id === view}
          aria-controls="view"
          tabIndex={item.id === view ? 0 : -1}
          onClick={() => navigate({ view: item.id })}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

function SearchNote({ query, places }: { query: ParsedQuery; places: PlaceIndex }) {
  const parts: ReactNode[] = [];
  for (const slot of ["origin", "dest"] as const) {
    const place = query[slot];
    if (!place) continue;
    if (place.viaAlias) parts.push(<span key={`${slot}-alias`}>{place.viaAlias} is now {place.iata}.</span>);
    if (place.alternatives.length) {
      const city = places.byCode.get(place.iata)?.municipality;
      parts.push(
        <span key={slot}>
          Showing {place.iata} for {city}. Switch to{" "}
          {place.alternatives.slice(0, 3).map((iata) => (
            <button key={iata} type="button" className="link mono" onClick={() => navigate({ [slot]: iata })}>{iata}</button>
          ))}
        </span>,
      );
    }
  }
  if (query.unresolved.length) {
    parts.push(<span key="unresolved">Could not use “{query.unresolved.join(" ")}”. Try a city or a three-letter airport code.</span>);
  }
  return <p className="search-note" role="status">{parts}</p>;
}

/** An airport by current code, or by a code it used before (PBI is now DJT). */
function findAirport(places: PlaceIndex, code: string | null): Airport | null {
  if (!code) return null;
  return places.byCode.get(code) ?? places.airports.find((airport) => airport.aliases.split(",").includes(code)) ?? null;
}

function Ready({ site, airports }: { site: SiteFile; airports: AirportsFile }) {
  const url = useUrlState();
  const [detail, setDetail] = useState<Detail | null>(null);
  const [receipts, setReceipts] = useState(false);
  const [lastSearch, setLastSearch] = useState<ParsedQuery | null>(null);
  const places = useMemo(
    () => buildPlaceIndex(records(airports.airport_labels), airports.airports.map((hub) => hub.iata)),
    [airports],
  );
  const parser = useMemo(() => createLocalParser(places), [places]);

  const originAirport = findAirport(places, url.origin);
  const destAirport = findAirport(places, url.dest);
  const hub = airports.airports.find((item) => item.airport_id === originAirport?.airport_id) ?? null;
  const routeFile = useFile(hub ? `routes/${hub.iata}.json` : null);
  const route = routeFile.data ?? null;
  const dest =
    (route && destAirport && records(route.destinations).find((row) => row.dest_id === destAirport.airport_id)) || null;

  const scope = useMemo(() => {
    if (!hub) return { counts: { ...site.totals, n: site.totals.total_flights } as Counts, causes: site.causes, missing: site.totals.causes_missing_n };
    if (!route) return null;
    // The carriers table covers every flight, low-sample destinations included.
    const rows = records(route.carriers).filter((row) => !dest || row.dest_id === dest.dest_id);
    return { counts: sumCounts(rows), causes: combineCauses(rows), missing: rows.reduce((sum, row) => sum + row.causes_missing_n, 0) };
  }, [hub, route, dest, site]);

  const title = hub ? (dest ? `${hub.municipality} to ${dest.municipality}` : `Departures from ${hub.municipality}`) : "Is the airline to blame for your delay?";
  useEffect(() => {
    document.title = hub ? `${title} | Flight-Delay Reality Check` : "Flight-Delay Reality Check";
  }, [hub, title]);

  const search = (query: ParsedQuery) => {
    setLastSearch(query);
    const { month, weekday, window, hour, carrier } = query;
    const trip = { month, weekday, window, hour, carrier };
    // "Friday evening" on its own refines the route already on screen.
    if (!query.origin && !query.dest) navigate(trip);
    else navigate({ origin: query.origin?.iata ?? null, dest: query.dest?.iata ?? null, ...trip });
  };
  const noteFits =
    lastSearch &&
    (lastSearch.origin === null || lastSearch.origin.iata === url.origin) &&
    (lastSearch.dest === null || lastSearch.dest.iata === url.dest) &&
    (lastSearch.unresolved.length > 0 || [lastSearch.origin, lastSearch.dest].some((place) => place?.viaAlias || place?.alternatives.length));

  const View = VIEW_COMPONENTS[url.view];
  const noService = hub && route && url.dest && !dest;
  return (
    <>
      <header className="top">
        <a
          className="wordmark"
          href="./"
          onClick={(event) => {
            if (event.metaKey || event.ctrlKey || event.shiftKey) return;
            event.preventDefault();
            navigate({ origin: null, dest: null, view: "map", month: null, weekday: null, window: null, hour: null, carrier: null });
          }}
        >
          Flight-Delay Reality Check
        </a>
        <CommandBar parser={parser} places={places} onSearch={search} />
        <button type="button" className="quiet" onClick={() => setReceipts(true)}>Receipts and caveats</button>
      </header>
      {noteFits && <SearchNote query={lastSearch} places={places} />}
      <main>
        {(url.origin || url.dest) && !hub ? (
          <InboundNotice airports={airports} origin={originAirport} dest={destAirport} url={url} />
        ) : (
          <>
            <section className="strip" aria-label="At a glance">
              <div className="strip-title">
                <h1>{title}</h1>
                {hub ? (
                  <p>
                    <b className="mono">{dest ? `${hub.iata}–${dest.iata}` : hub.iata}</b>
                    {scope && <span><span className="mono">{count(scope.counts.n)}</span> flights, January 2025 to October 2026</span>}
                    {dest && <span><span className="mono">{count(dest.distance)}</span> miles</span>}
                    <button type="button" className="link" onClick={() => setDetail({ kind: "route" })}>Details</button>
                    <button type="button" className="link" onClick={() => navigate(dest ? { dest: null } : { origin: null, dest: null })}>
                      {dest ? `All of ${hub.iata}` : "All airports"}
                    </button>
                  </p>
                ) : (
                  <p>
                    <span>
                      <span className="mono">{count(site.totals.total_flights)}</span> U.S. domestic flights, January 2025 to October
                      2026. Airlines blamed themselves for <span className="mono">{percent(site.causes.carrier_share, 0)}</span> of delay minutes.
                    </span>
                  </p>
                )}
                {noService && (
                  <p className="note">
                    {destAirport ? `No nonstop flights from ${hub.iata} to ${destAirport.municipality} (${destAirport.iata}) in this data.` : `We don't know an airport called ${url.dest}.`}
                  </p>
                )}
              </div>
              {scope ? <Readouts counts={scope.counts} /> : <Status file={routeFile} name={`routes/${hub!.iata}.json`} what={`Flights from ${hub!.iata}`} />}
            </section>
            {route && <TripLine route={route} hub={hub!} dest={dest} url={url} go={navigate} />}
            {scope && <CauseBar causes={scope.causes} missing={scope.missing} />}
          </>
        )}
        <Tabs view={url.view} />
        <div id="view" role="tabpanel" aria-labelledby={`tab-${url.view}`} className="view">
          <ViewBoundary key={url.view}>
            <Suspense fallback={<p className="status" role="status">Loading view</p>}>
              <View airports={airports} places={places} hub={hub} route={route} dest={dest} url={url} go={navigate} open={setDetail} />
            </Suspense>
          </ViewBoundary>
        </div>
      </main>
      <footer>
        <p>
          Data: U.S. DOT Bureau of Transportation Statistics and OurAirports, both public domain. Not affiliated with
          or endorsed by DOT.
        </p>
      </footer>
      {detail && <DetailDrawer detail={detail} airports={airports} hub={hub} route={route} dest={dest} onClose={() => setDetail(null)} />}
      {receipts && <Suspense fallback={null}><Receipts onClose={() => setReceipts(false)} /></Suspense>}
    </>
  );
}

export function App() {
  const site = useFile("site.json");
  const airports = useFile("airports.json");
  if (site.data && airports.data) return <Ready site={site.data} airports={airports.data} />;
  const failed = site.status === "error" ? { file: site, name: "site.json" as const } : { file: airports, name: "airports.json" as const };
  return (
    <main className="booting">
      <h1>Flight-Delay Reality Check</h1>
      <Status {...failed} what="Flight data" />
    </main>
  );
}
