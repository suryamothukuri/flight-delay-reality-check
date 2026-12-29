import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { load, useFile } from "../exports/store";
import { records } from "../exports/table";
import type { AirportsFile, Counts, SiteFile } from "../exports/types";
import { count, percent } from "../lib/format";
import { monthName } from "../lib/time";
import { combineCauses, lateRate, sumCounts } from "../lib/rates";
import { CARRIERS } from "../lib/carriers";
import { describeQuery } from "../query/describe";
import { createLocalParser } from "../query/localParser";
import { needsIndex, settle } from "../query/pickRoute";
import { stateInWords, STATES } from "../query/states";
import { buildPlaceIndex, cityOf, type Airport, type PlaceIndex } from "../query/places";
import type { ParsedQuery } from "../query/types";
import { CauseBar } from "../ui/CauseBar";
import { CommandBar } from "../ui/CommandBar";
import { DetailDrawer } from "../ui/DetailDrawer";
import { Status } from "../ui/Status";
import { AirlineLine } from "./AirlineLine";
import { Banner, Hero } from "./Hero";
import { InboundNotice } from "./InboundNotice";
import { Readouts } from "./Readouts";
import { StateNotice } from "./StateNotice";
import { isDated, TripLine } from "./TripLine";
import { TripSummary } from "./TripSummary";
import { sameEnds } from "./trip";
import type { Detail, ViewProps } from "./types";
import { navigate, useUrlState, VIEWS, type UrlState, type ViewId } from "./urlState";

const VIEW_COMPONENTS: Record<ViewId, React.ComponentType<ViewProps>> = {
  map: lazy(() => import("../views/MapView")),
  ranking: lazy(() => import("../views/RankingView")),
  domino: lazy(() => import("../views/DominoView")),
  timing: lazy(() => import("../views/TimingView")),
  schedule: lazy(() => import("../views/ScheduleView")),
  risk: lazy(() => import("../views/RiskView")),
};
const Receipts = lazy(() => import("../ui/Receipts"));
/** Set only by `npm run build:deploy`. Without it, the helper is not in the build at all. */
const AI_HELPER = import.meta.env.VITE_AI_HELPER === "1";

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
          data-band={item.id}
          tabIndex={item.id === view ? 0 : -1}
          onClick={() => navigate({ view: item.id })}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

const SLOTS = ["origin", "dest"] as const;
/** How long a search waits for the route index before it goes ahead with each city's default airport. */
const INDEX_WAIT_MS = 4000;

/** "asking" while the AI helper reads the question, "read" if the query is its reading. */
type Helper = "asking" | "read" | null;

function SearchNote({ query, places, helper, month }: { query: ParsedQuery; places: PlaceIndex; helper: Helper; month: number | null }) {
  const parts: ReactNode[] = [];
  if (AI_HELPER && helper === "read") {
    parts.push(<span key="helper">Read by an AI helper as {describeQuery(query, places).join(", ")}. Change it if that's wrong.</span>);
  }
  for (const slot of SLOTS) {
    const place = query[slot];
    if (!place) continue;
    if (place.viaAlias) parts.push(<span key={`${slot}-alias`}>{place.viaAlias} is now {place.iata}.</span>);
    if (place.alternatives.length && !place.chosenBy) {
      const city = places.byCode.get(place.iata)?.municipality;
      parts.push(
        <span key={slot}>
          Showing {place.iata} for {city}. Switch to{" "}
          {place.alternatives.slice(0, 3).map((iata) => (
            <button key={iata} type="button" className="link" onClick={() => navigate({ [slot]: iata })}>{iata}</button>
          ))}
        </span>,
      );
    }
  }
  const chosen = SLOTS.filter((slot) => query[slot]?.chosenBy);
  if (chosen.length) {
    const others = chosen.flatMap((slot) => query[slot]!.alternatives.slice(0, 3).map((iata) => ({ slot, iata })));
    const why = query[chosen[0]!]!.chosenBy === "airline" ? `where ${CARRIERS[query.carrier!]} flies most`
      : query.state ? `which has the most nonstop flights to ${stateInWords(query.state)}` : "the busiest nonstop route";
    parts.push(
      <span key="chosen">
        Showing {chosen.map((slot) => `${query[slot]!.iata} for ${places.byCode.get(query[slot]!.iata)?.municipality}`).join(" and ")}, {why}.
        {others.length > 0 && " Switch to "}
        {others.map(({ slot, iata }) => (
          <button key={`${slot}-${iata}`} type="button" className="link" onClick={() => navigate({ [slot]: iata })}>{iata}</button>
        ))}
      </span>,
    );
  }
  if (query.exactDate && month !== null) {
    parts.push(<span key="date">Exact dates and holidays aren't split out separately—showing all of {monthName(month)}.</span>);
  }
  if (AI_HELPER && helper === "asking") parts.push(<span key="asking">Reading your question</span>);
  else if (query.unresolved.length) {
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
  const [helper, setHelper] = useState<Helper>(null);
  const searches = useRef(0);
  const [searching, setSearching] = useState(false);
  const index = useFile(searching ? "route_index.json" : null).data ?? null;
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
  const dest = useMemo(() => {
    const row = route && destAirport && records(route.destinations).find((item) => item.dest_id === destAirport.airport_id);
    return row ? { ...row, municipality: cityOf(row) } : null;
  }, [route, destAirport]);

  const scope = useMemo(() => {
    if (!hub) return { counts: { ...site.totals, n: site.totals.total_flights } as Counts, causes: site.causes, missing: site.totals.causes_missing_n };
    if (!route) return null;
    // The carriers table covers every flight, low-sample destinations included.
    const rows = records(route.carriers).filter((row) => !dest || row.dest_id === dest.dest_id);
    return { counts: sumCounts(rows), causes: combineCauses(rows), missing: rows.reduce((sum, row) => sum + row.causes_missing_n, 0) };
  }, [hub, route, dest, site]);

  /** The search named a state, and which airport there is still open. An unknown or uncovered start is explained first. */
  const asking = !url.origin || hub ? url.state : null;
  const title = asking ? `${hub ? hub.municipality : "Flights"} to ${STATES[asking]}` : hub ? (dest ? `${hub.municipality} to ${dest.municipality}` : `Departures from ${hub.municipality}`) : "Is the airline to blame for your delay?";
  useEffect(() => {
    document.title = hub || asking ? `${title} | Flight-Delay Reality Check` : "Flight-Delay Reality Check";
  }, [hub, asking, title]);

  const show = (query: ParsedQuery) => {
    setLastSearch(query);
    const { month, weekday, window, hour, carrier } = query;
    const trip: Partial<UrlState> = { month, weekday, window, hour, carrier };
    // "Best day to fly" is answered by the Timing tab, which needs a starting airport we cover.
    const start = query.origin?.iata;
    if (query.asksWhen && (start ? places.byCode.get(start)?.rank : !query.dest && !query.state)) trip.view = "timing";
    // "Friday evening" on its own refines the route already on screen.
    if (!query.origin && !query.dest && !query.state) navigate(trip);
    else navigate({ origin: query.origin?.iata ?? null, dest: query.dest?.iata ?? null, state: query.state ?? null, ...trip });
  };
  /** Waits for the index even if the box was never focused, so a pasted question cannot get ahead of it. */
  const settled = async (query: ParsedQuery): Promise<ParsedQuery> => {
    if (!needsIndex(query)) return query;
    const late = new Promise<null>((resolve) => setTimeout(resolve, INDEX_WAIT_MS, null));
    return settle(query, await Promise.race([load("route_index.json").catch(() => null), late]), places);
  };
  const search = async (read: ParsedQuery, text?: string) => {
    const mine = ++searches.current;
    setHelper(null);
    const query = await settled(read);
    if (mine !== searches.current) return; // a newer search has started
    show(query); // Our own reading shows at once. The helper can only add to it.
    if (!AI_HELPER || !text || !query.unresolved.length || (query.origin && (query.dest || query.state))) return;
    const address = window.location.search;
    setHelper("asking");
    const better = await import("../query/aiParser")
      .then(({ askHelper }) => askHelper(text, query, parser))
      .then((answer) => answer && settled(answer))
      .catch(() => null);
    if (mine !== searches.current) return;
    // Someone who has moved on in the meantime keeps the page they chose.
    const use = window.location.search === address ? better : null;
    setHelper(use && "read");
    if (use) show(use);
  };
  /** An airport was picked in the state searched for. The rest of the search still stands. */
  const pickInState = (iata: string) => {
    setLastSearch((search) => {
      if (!search?.origin || !search.state) return search;
      // Only offer a switch to an airport that flies there too.
      const alternatives = search.origin.alternatives.filter((from) => index?.[from]?.[iata]);
      return { ...search, state: undefined, origin: { iata: search.origin.iata, alternatives }, dest: { iata, alternatives: [] } };
    });
    navigate({ dest: iata });
  };
  /** The whole month shown for a full date, while that month and an airport are still on screen. */
  const dateMonth = lastSearch?.exactDate && hub && lastSearch.month === url.month ? url.month : null;
  const noteFits =
    lastSearch &&
    (lastSearch.origin === null || lastSearch.origin.iata === url.origin) &&
    (lastSearch.dest === null || lastSearch.dest.iata === url.dest) &&
    (lastSearch.state ?? null) === url.state &&
    (helper || dateMonth !== null || lastSearch.unresolved.length > 0 || [lastSearch.origin, lastSearch.dest].some((place) => place?.viaAlias || place?.chosenBy || place?.alternatives.length));

  const View = VIEW_COMPONENTS[url.view];
  const noService = hub && route && url.dest && !dest;
  const covered = !(url.origin || url.dest) || hub;
  const note = noteFits && <SearchNote query={lastSearch} places={places} helper={helper} month={dateMonth} />;
  return (
    <>
      <div className="page">
        <Banner />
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
            {/* Material Symbols "flight", cropped to the drawing so the wing tip sits on the page margin. Also in favicon.svg. */}
            <svg viewBox="96 -864 768 768" width="28" height="28" fill="currentColor" aria-hidden="true">
              <path d="M336-96v-48l84-63v-222L96-336v-72l324-185v-211q0-25 17.5-42.5T480-864q25 0 42.5 17.5T540-804v211l324 185v72l-324-93v222l84 63v48l-144-48-144 48Z" />
            </svg>
            Flight-Delay Reality Check
          </a>
          <CommandBar parser={parser} places={places} index={index} onReady={() => setSearching(true)} onSearch={search} />
          <button type="button" className="link" onClick={() => setReceipts(true)}>Receipts and caveats</button>
        </header>
        <main>
          {asking ? (
            <StateNotice key={`${asking} ${url.origin}`} places={places} state={asking} hub={hub} url={url} note={note} onPick={pickInState} />
          ) : !covered ? (
            <InboundNotice airports={airports} origin={originAirport} dest={destAirport} url={url} note={note} />
          ) : (
            <>
              <Hero title={title} note={note}>
                {hub ? (
                  <p>
                    <b>{dest ? `${hub.iata}–${dest.iata}` : hub.iata}</b>
                    {scope && <span>{count(scope.counts.n)} nonstop {scope.counts.n === 1 ? "flight" : "flights"}, January 2025 to October 2026</span>}
                    {dest && <span>{count(dest.distance)} miles</span>}
                    <button type="button" className="link" onClick={() => setDetail({ kind: "route" })}>Details</button>
                    <button type="button" className="link" onClick={() => navigate(dest ? { dest: null } : { origin: null, dest: null })}>
                      {dest ? `All of ${hub.iata}` : "All airports"}
                    </button>
                  </p>
                ) : (
                  <p>
                    <span>
                      {count(site.totals.total_flights)} U.S. domestic flights, January 2025 to October 2026. Airlines blamed
                      themselves for {percent(site.causes.carrier_share, 0)} of delay minutes.
                    </span>
                  </p>
                )}
              </Hero>
              <section className={route && isDated(url) ? "glance card dated" : "glance card"} aria-label="At a glance">
                {noService && (
                  <p className="note">
                    {sameEnds(hub, url) ? `Both ends of this trip are ${hub.iata}. Choose a different destination. Until then, this shows all departures from ${hub.municipality}.` : destAirport ? `No nonstop flights from ${hub.iata} to ${destAirport.municipality} (${destAirport.iata}) in this data.` : `We don't know an airport called ${url.dest}.`}
                  </p>
                )}
                {url.carrier && (!hub || route) && <AirlineLine carrier={url.carrier} hub={hub} route={route} dest={dest} noService={!!noService} />}
                {route && scope && <TripSummary hub={hub!} dest={dest} counts={scope.counts} causes={scope.causes} usual={lateRate(site.totals)!} />}
                {url.carrier && scope && <h2 className="covers">All airlines {!hub ? "nationwide" : dest ? `on ${hub.iata}–${dest.iata}` : `from ${hub.iata}`}</h2>}
                {scope ? <Readouts counts={scope.counts} /> : <Status file={routeFile} name={`routes/${hub!.iata}.json`} what={`Flights from ${hub!.iata}`} />}
                {route && <TripLine route={route} hub={hub!} dest={dest} url={url} span={site.data_window} go={navigate} />}
                {scope && <CauseBar causes={scope.causes} missing={scope.missing} />}
              </section>
            </>
          )}
          <Tabs view={url.view} />
          <div id="view" role="tabpanel" aria-labelledby={`tab-${url.view}`} className="view" data-band={url.view}>
            <ViewBoundary key={url.view}>
              <Suspense fallback={<p className="status" role="status">Loading view</p>}>
                <View airports={airports} places={places} hub={hub} route={route} dest={dest} url={url} go={navigate} open={setDetail} />
              </Suspense>
            </ViewBoundary>
          </div>
        </main>
      </div>
      <footer>
        <p>
          Data: U.S. DOT Bureau of Transportation Statistics and OurAirports, both public domain. Not affiliated with
          or endorsed by DOT.
        </p>
        <p>
          Photos: <a href="https://wordpress.org/photos/photo/53767ef92a/">wing</a> by Georg Kevin Paquet,{" "}
          <a href="https://wordpress.org/photos/photo/46269e2478/">dusk</a> by Robert Quesada Borbon, CC0.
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
