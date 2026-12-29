import "./ranking.css";
import { scaleLinear } from "@visx/scale";
import { useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { HeadToHead, HeadWindow, NationalFile, RouteFile } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, percent, points } from "../lib/format";
import { lateRate, sumCounts } from "../lib/rates";
import { DataTable } from "../ui/DataTable";
import { Picker } from "../ui/Picker";
import { Segmented } from "../ui/Segmented";
import { SlopeChart, type Slope } from "../ui/SlopeChart";
import { Status } from "../ui/Status";
import { Figure } from "../ui/Figure";
import { groupBy } from "../lib/groupBy";
import { hereInWords, longDate, pointsHere, rateBounds } from "./rankingData";

type Window = Exclude<HeadWindow, "2025 (12 mo)">;
const WINDOW_OPTIONS: { value: Window; label: string }[] = [
  { value: "All months", label: "All 22 months" },
  { value: "2025 (Jan-Oct)", label: "Jan–Oct 2025" },
  { value: "2026 (Jan-Oct)", label: "Jan–Oct 2026" },
];

/** Gap to rivals on shared routes, months and times. Never added to a national rate. */
function GapChart({ national, hawaii, hub, route, dest, open }: { national: NationalFile; hawaii: boolean } & Pick<ViewProps, "hub" | "route" | "dest" | "open">) {
  const [window, setWindow] = useState<Window>("All months");
  const [picked, setIslands] = useState<"with" | "without">("with");
  const islands = hawaii ? picked : "with"; // without its switch on screen, the filter is off
  const overall = new Map(records(national.marketing.overall).map((row) => [row.carrier, row]));
  const inter = new Map(national.metadata.matched.inter_island.carriers.map((row) => [row.carrier, row]));
  const rows = records(national.marketing.matched)
    .map((row) => {
      const without = islands === "without" ? inter.get(row.carrier) : undefined;
      const gap = {
        "All months": without ? without.matched_gap_excluding_inter_island : row.matched_gap,
        "2025 (Jan-Oct)": without ? without.excluding_inter_island_jan_oct_2025 : row.matched_gap_jan_oct_2025,
        "2026 (Jan-Oct)": without ? without.excluding_inter_island_jan_oct_2026 : row.matched_gap_jan_oct_2026,
      }[window];
      return { ...row, gap, changed: !!without };
    })
    .sort((a, b) => Number(a.low_coverage) - Number(b.low_coverage) || (a.gap ?? 1) - (b.gap ?? 1));
  // One scale for every choice above the chart, so bars can be compared between months.
  const gaps = [
    ...records(national.marketing.matched).flatMap((row) => [row.matched_gap, row.matched_gap_jan_oct_2025, row.matched_gap_jan_oct_2026]),
    ...national.metadata.matched.inter_island.carriers.flatMap((row) => [row.matched_gap_excluding_inter_island, row.excluding_inter_island_jan_oct_2025, row.excluding_inter_island_jan_oct_2026]),
  ];
  const [, edge] = rateBounds([0, ...gaps.map((gap) => Math.abs(gap ?? 0))]);
  const x = scaleLinear({ domain: [-edge / 100, edge / 100], range: [0, 100] });
  const here = new Set(dest && route ? records(route.carriers).filter((row) => row.dest_id === dest.dest_id && row.n > 0).map((row) => row.carrier) : []);
  const place = hub && dest ? `${hub.iata}–${dest.iata}` : null;
  return (
    <>
      <div className="controls">
        <Segmented label="Months" options={WINDOW_OPTIONS} value={window} onChange={setWindow} />
        {hawaii && (
          <Segmented
            label="Flights between Hawaiian islands"
            options={[{ value: "with", label: "All flights" }, { value: "without", label: "Without inter-island Hawaii" }]}
            value={islands}
            onChange={setIslands}
          />
        )}
      </div>
      {place && here.size > 0 && (
        <p className="readline">The gaps cover the whole country, not just {place}.</p>
      )}
      <ul className="legend">
        <li><i className="worse" aria-hidden="true" />More often late than rivals</li>
        <li><i className="better" aria-hidden="true" />Less often late than rivals</li>
        {here.size > 0 && <li><span className="here-tag">Flies {place}</span>On your route</li>}
      </ul>
      <div className="gap-chart" role="group" aria-label="Late rate compared with rivals, in percentage points">
        <div className="gap-row head" aria-hidden="true">
          <span>Airline</span>
          <span className="gap-axis"><b>Less often late than rivals</b><b>More often late than rivals</b></span>
          <span>Gap, points</span>
          <span className="wide-only">Flights with rivals</span>
        </div>
        <div className="gap-row head scale" aria-hidden="true">
          <span />
          <span className="gap-ticks">
            {[-edge, -edge / 2, 0, edge / 2, edge].map((tick) => <span key={tick} style={{ left: `${x(tick / 100)}%` }}>{tick === 0 ? "0" : points(tick / 100, Number.isInteger(tick) ? 0 : 1)}</span>)}
          </span>
        </div>
        {rows.map((row) => {
          const gap = row.gap ?? 0;
          const kind = ["gap-row", row.low_coverage && "low", here.has(row.carrier) && "here"].filter(Boolean).join(" ");
          return (
            <button key={row.carrier} type="button" className={kind} onClick={() => open({ kind: "carrier", carrier: row.carrier })}>
              <span>
                <b className="mono">{row.carrier}</b> <span className="airline">{CARRIERS[row.carrier]}</span>
                {here.has(row.carrier) && <span className="here-tag">Flies {place}</span>}
              </span>
              <span className="gap-track">
                <i
                  className={gap > 0 ? "worse" : "better"}
                  style={{ left: `${Math.min(x(0), x(gap))}%`, width: `${Math.abs(x(gap) - x(0))}%` }}
                />
              </span>
              <span className="mono">{points(row.gap)}</span>
              <span className="mono wide-only">{percent(row.coverage_pct / 100, 0)}</span>
            </button>
          );
        })}
      </div>
      <p className="note">
        Each airline against its rivals on the same routes, months and times of day. A gap covers only those shared
        flights, so it cannot be added to a national rate.
        {islands === "without"
          ? " Short hops between Hawaiian islands are left out for Alaska + Hawaiian and Southwest, the airlines they affect."
          : " Short hops between Hawaiian islands move Alaska + Hawaiian and Southwest a lot."}
        {rows.some((row) => row.low_coverage) && " Muted airlines share too few flights with rivals to rank."}
      </p>
      <DataTable
        caption={`Matched gap, ${WINDOW_OPTIONS.find((item) => item.value === window)!.label}`}
        columns={["Airline", "Gap to rivals (points)", "Share of flights with rivals", "National late rate, all 22 months"]}
        rows={rows.map((row) => ({
          key: row.carrier,
          cells: [CARRIERS[row.carrier], points(row.gap), percent(row.coverage_pct / 100, 0), percent(overall.get(row.carrier)?.delay_15_rate)],
          onSelect: () => open({ kind: "carrier", carrier: row.carrier }),
        }))}
      />
    </>
  );
}

/** Late rate per airline over all flights from an airport, within one window. */
function hubRates(route: RouteFile, window: Window): Map<string, number | null> {
  const inWindow = (month: string) =>
    window === "All months" || (month.startsWith(window.slice(0, 4)) && Number(month.slice(5)) <= 10);
  const groups = groupBy(records(route.months).filter((row) => inWindow(row.year_month)), (row) => row.carrier);
  return new Map([...groups].map(([carrier, rows]) => [carrier, lateRate(sumCounts(rows))]));
}

/** Two airlines: all their flights on the left, only the flights they share on the right. */
function HeadToHeadPanel({ national, hub, route, open }: { national: NationalFile } & Pick<ViewProps, "hub" | "route" | "open">) {
  const [window, setWindow] = useState<Window>("All months");
  const [chosen, setChosen] = useState<string | null>(null);
  const table: HeadToHead[] = hub
    ? records(national.airport_head_to_head).filter((row) => row.iata === hub.iata)
    : records(national.head_to_head_windows);
  const pairs = table
    .filter((row) => row.window === "All months")
    .sort((a, b) => Number(b.stable_reversal) - Number(a.stable_reversal) || b.matched_weight_n - a.matched_weight_n);
  if (!pairs.length) return <p className="status">No two airlines share enough routes from {hub?.iata} to compare.</p>;
  const key = (row: HeadToHead) => `${row.carrier_a}|${row.carrier_b}`;
  const pair = pairs.find((row) => key(row) === chosen) ?? pairs[0]!;
  const row = table.find((item) => item.window === window && key(item) === key(pair));

  const yoy = new Map(records(national.marketing.yoy).map((item) => [item.carrier, item]));
  const overall = new Map(records(national.marketing.overall).map((item) => [item.carrier, item.delay_15_rate]));
  const fromHub = hub && route ? hubRates(route, window) : null;
  const allFlights = (carrier: string) => {
    if (hub) return fromHub?.get(carrier) ?? null;
    if (window === "All months") return overall.get(carrier) ?? null;
    return yoy.get(carrier)?.[window.startsWith("2025") ? "delay_15_rate_2025" : "delay_15_rate_2026"] ?? null;
  };
  const [a, b] = [pair.carrier_a, pair.carrier_b];
  const [leftA, leftB] = [allFlights(a), allFlights(b)];
  const ready = row && leftA !== null && leftB !== null;
  const slopes: Slope[] = ready
    ? [
        { id: a, name: CARRIERS[a]!, left: leftA, right: row.rate_a, strong: true },
        { id: b, name: CARRIERS[b]!, left: leftB, right: row.rate_b, strong: true },
      ]
    : [];
  let words = null;
  if (ready) {
    const better = row.overall_gap < 0 ? a : b;
    const matchedBetter = row.gap < 0 ? a : b;
    const won = matchedBetter === a ? row.routes_won_a : row.routes_won_b;
    const flipped = better !== matchedBetter;
    // A Simpson's paradox needs the overall loser to win most shared routes as well.
    const paradox = pair.stable_reversal && flipped && won / row.routes_shared > 0.5;
    words = (
      <div className="finding">
        <h3>{!flipped ? "The order holds after matching" : paradox ? "A Simpson's paradox" : "The order flips after matching"}</h3>
        <p>
          Over all {hub ? `flights from ${hub.iata}` : "flights"}, <b>{CARRIERS[better]}</b> is late less often, by{" "}
          <b className="mono">{(Math.abs(row.overall_gap) * 100).toFixed(1)}</b> points. On the same routes, months and times of day,{" "}
          <b>{CARRIERS[matchedBetter]}</b> is late less often, by <b className="mono">{(Math.abs(row.gap) * 100).toFixed(1)}</b> points, and does
          better on <b className="mono">{won}</b> of <b className="mono">{row.routes_shared}</b> shared routes.
        </p>
        {pair.stable_reversal && <p>The flip holds overall and in January to October of both years.</p>}
        {flipped && !pair.stable_reversal && <p>This flip does not hold in every period we checked, so treat it as a maybe.</p>}
        {row.low_sample && <p>Few flights are shared here, so this could be noise.</p>}
        <p className="note">Based on {count(row.matched_weight_n)} matched flights for each airline.</p>
      </div>
    );
  }
  return (
    <>
      <div className="controls">
        <Picker
          label="Airlines"
          options={pairs.map((item) => ({
            value: key(item),
            label: `${CARRIERS[item.carrier_a]} and ${CARRIERS[item.carrier_b]}`,
            note: item.stable_reversal ? "order flips" : undefined,
          }))}
          value={key(pair)}
          onChange={setChosen}
        />
        <Segmented label="Months" options={WINDOW_OPTIONS} value={window} onChange={setWindow} />
      </div>
      {ready ? (
        <div className="split">
          <SlopeChart
            slopes={slopes}
            leftTitle={hub ? `All flights from ${hub.iata}` : "All flights"}
            rightTitle="Shared flights only"
            summary={`${CARRIERS[a]}: ${percent(leftA)} late over all flights, ${percent(row.rate_a)} on shared flights. ${CARRIERS[b]}: ${percent(leftB)} and ${percent(row.rate_b)}.`}
            onSelect={(carrier) => open({ kind: "carrier", carrier })}
          />
          {words}
        </div>
      ) : (
        <p className="status">These airlines share no flights in this period.</p>
      )}
    </>
  );
}

/** Each airline's nationwide late rate against its own rate at the airport or on the route. */
function LocalRates({ national, hub, route, dest, open }: { national: NationalFile } & Pick<ViewProps, "hub" | "route" | "dest" | "open">) {
  if (!hub || !route) return <p className="status" role="status">Loading flights</p>;
  const overall = new Map(records(national.marketing.overall).map((row) => [row.carrier, row]));
  const groups = groupBy(records(route.carriers).filter((row) => !dest || row.dest_id === dest.dest_id), (row) => row.carrier);
  const all = [...groups].map(([carrier, group]) => ({ carrier, counts: sumCounts(group) }));
  const enough = all.filter((row) => row.counts.completed_n >= 30);
  const rows = enough
    .flatMap(({ carrier, counts }) => {
      const [nationwide, here] = [overall.get(carrier)?.delay_15_rate, lateRate(counts)];
      return nationwide == null || here === null ? [] : [{ carrier, name: CARRIERS[carrier]!, n: counts.completed_n, nationwide, here }];
    })
    .sort((a, b) => a.here - b.here);
  const average = lateRate(sumCounts(all.map((row) => row.counts)));
  const place = dest ? `${hub.iata}–${dest.iata}` : hub.iata;
  const [low, high] = rateBounds(rows.flatMap((row) => [row.nationwide, row.here]).concat(average ?? []));
  const x = scaleLinear({ domain: [low / 100, high / 100], range: [0, 100] });
  const step = high - low > 25 ? 10 : 5;
  const ticks = Array.from({ length: Math.floor((high - low) / step) + 1 }, (_, i) => low + i * step);
  return (
    <>
      <p className="readline" data-caveat>
        <b>Not adjusted</b> for {dest ? "month or time of day" : "route, month or time of day"}: these are actual late rates over all 22 months.
        {rows.length > 0 && all.length > rows.length && " Airlines with under 30 completed flights here are only in the table."}
      </p>
      {rows.length > 0 ? (
        <>
          <p>{hereInWords(rows)} The line shows how far each one moves.</p>
          <ul className="legend">
            <li><i className="dot-key" aria-hidden="true" />Nationwide</li>
            <li><i className="dot-key place" aria-hidden="true" />{dest ? `${place}, your route` : `From ${place}`}</li>
          </ul>
          <div className="rate-rows" role="group" aria-label={`Late rate nationwide and ${dest ? "on" : "at"} ${place}`}>
            <div className="rate-row head" aria-hidden="true">
              <span>Airline</span>
              <span className="rate-axis">
                <b>Less often late</b><b>More often late</b>
                {average !== null && <span className="ref-label" style={{ "--at": `${x(average)}%` } as React.CSSProperties}><span>All airlines {percent(average)}</span></span>}
                <span className="gap-ticks">{ticks.map((tick) => <span key={tick} style={{ left: `${x(tick / 100)}%` }}>{tick}%</span>)}</span>
              </span>
              <span>Nationwide</span>
              <span>{place}</span>
            </div>
            {rows.map((row) => {
              const total = overall.get(row.carrier)!;
              return (
                <button key={row.carrier} type="button" className="rate-row" onClick={() => open({ kind: "carrier", carrier: row.carrier })}>
                  <span className="rate-name">
                    <b>{row.name}</b>
                    <small>{pointsHere(row.here, row.nationwide)}</small>
                    <small>{count(row.n)} completed flights</small>
                    {total.partial_window && <span className="badge">Flights end {longDate(total.last_flight_date)}</span>}
                  </span>
                  <span className="rate-track" aria-hidden="true">
                    <span>
                      {ticks.map((tick) => <i key={tick} className="rate-grid" style={{ left: `${x(tick / 100)}%` }} />)}
                      {average !== null && <i className="rate-ref" style={{ left: `${x(average)}%` }} />}
                      <i className="rate-link" style={{ left: `${x(Math.min(row.here, row.nationwide))}%`, width: `${Math.abs(x(row.here) - x(row.nationwide))}%` }} />
                      <i className="dot-key" style={{ left: `${x(row.nationwide)}%` }} />
                      <i className="dot-key place" style={{ left: `${x(row.here)}%` }} />
                    </span>
                  </span>
                  <span className="rate-was"><small className="narrow-only">Nationwide </small><span className="mono">{percent(row.nationwide)}</span></span>
                  <span className="rate-now"><small className="narrow-only">{place} </small><Figure text={percent(row.here)} /></span>
                </button>
              );
            })}
          </div>
        </>
      ) : <p>Every airline here has under 30 completed flights, too few to compare. The table lists them.</p>}
      <DataTable
        caption={`Late rate by airline, ${dest ? place : `from ${place}`}`}
        columns={["Airline", "Scheduled here", "Completed here", "Late here", "Late nationwide"]}
        rows={all.sort((a, b) => b.counts.n - a.counts.n).map(({ carrier, counts }) => ({
          key: carrier,
          cells: [CARRIERS[carrier], count(counts.n), count(counts.completed_n), percent(lateRate(counts)), percent(overall.get(carrier)?.delay_15_rate)],
          onSelect: () => open({ kind: "carrier", carrier }),
        }))}
      />
    </>
  );
}

type Mode = "gap" | "pair" | "here";

export default function RankingView({ airports, hub, route, dest, url, open }: ViewProps) {
  const file = useFile("national_rankings.json");
  /** The comparison picked, and the search it was picked for. A new search starts on its own view again. */
  const [picked, setPicked] = useState<{ mode: Mode; search: string } | null>(null);
  const search = `${url.origin} ${url.dest}`;
  const mode = picked?.search === search ? picked.mode : dest ? "here" : "gap";
  if (file.status !== "ready") return <Status file={file} name="national_rankings.json" what="Airline comparisons" />;
  if (hub && url.dest && !route) return <p className="status" role="status">Loading flights</p>;
  const national = file.data;
  const region = dest && records(airports.airport_labels).find((row) => row.airport_id === dest.dest_id)?.region;
  const hawaii = !hub || hub.region === "US-HI" || region === "US-HI";
  const shown = mode === "here" && !hub ? "gap" : mode;
  const place = hub && (dest ? `On ${hub.iata}–${dest.iata}` : `At ${hub.iata}`);
  const title = {
    gap: "Who is late less often than their rivals?",
    pair: hub ? `Two airlines at ${hub.iata}, like for like` : "Two airlines, like for like",
    here: `Airlines ${place?.replace(/^./, (first) => first.toLowerCase())}`,
  }[shown];
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>{title}</h2>
        <Segmented<Mode>
          label="Comparison"
          options={[
            { value: "gap", label: "Matched gap" },
            { value: "pair", label: "Two airlines" },
            ...(place ? [{ value: "here" as const, label: place }] : []),
          ]}
          value={shown}
          onChange={(value) => setPicked({ mode: value, search })}
        />
      </div>
      {shown === "gap" ? <GapChart national={national} hawaii={hawaii} hub={hub} route={route} dest={dest} open={open} />
        : shown === "pair" ? <HeadToHeadPanel key={hub?.iata ?? "all"} national={national} hub={hub} route={route} open={open} />
        : <LocalRates national={national} hub={hub} route={route} dest={dest} open={open} />}
    </div>
  );
}
