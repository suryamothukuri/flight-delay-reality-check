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
import { groupBy } from "../lib/groupBy";

type Window = Exclude<HeadWindow, "2025 (12 mo)">;
const WINDOW_OPTIONS: { value: Window; label: string }[] = [
  { value: "All months", label: "All 22 months" },
  { value: "2025 (Jan-Oct)", label: "Jan–Oct 2025" },
  { value: "2026 (Jan-Oct)", label: "Jan–Oct 2026" },
];

/** Gap to rivals on shared routes, months and times. Never added to a national rate. */
function GapChart({ national, open }: { national: NationalFile } & Pick<ViewProps, "open">) {
  const [window, setWindow] = useState<Window>("All months");
  const [islands, setIslands] = useState<"with" | "without">("with");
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
  const x = scaleLinear({ domain: [-0.1, 0.1], range: [0, 100], clamp: true });
  return (
    <>
      <div className="controls">
        <Segmented label="Months" options={WINDOW_OPTIONS} value={window} onChange={setWindow} />
        <Segmented
          label="Flights between Hawaiian islands"
          options={[{ value: "with", label: "All flights" }, { value: "without", label: "Without inter-island Hawaii" }]}
          value={islands}
          onChange={setIslands}
        />
      </div>
      <div className="gap-chart" role="group" aria-label="Late rate compared with rivals, in percentage points">
        <div className="gap-row head" aria-hidden="true">
          <span>Airline</span>
          <span className="gap-axis"><span>Less often late than rivals</span><span>More often late</span></span>
          <span>Gap, points</span>
          <span className="wide-only">Flights with rivals</span>
        </div>
        {rows.map((row) => {
          const gap = row.gap ?? 0;
          return (
            <button key={row.carrier} type="button" className={row.low_coverage ? "gap-row low" : "gap-row"} onClick={() => open({ kind: "carrier", carrier: row.carrier })}>
              <span><b className="mono">{row.carrier}</b> <span className="airline">{CARRIERS[row.carrier]}</span></span>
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

/** National late rate against the late rate at the selected airport or on the selected route. */
function LocalSlope({ national, hub, route, dest, open }: { national: NationalFile } & Pick<ViewProps, "hub" | "route" | "dest" | "open">) {
  if (!hub || !route) return null;
  const overall = new Map(records(national.marketing.overall).map((row) => [row.carrier, row.delay_15_rate]));
  const groups = groupBy(records(route.carriers).filter((row) => !dest || row.dest_id === dest.dest_id), (row) => row.carrier);
  const rows = [...groups].map(([carrier, group]) => ({ carrier, counts: sumCounts(group) }));
  const enough = rows.filter((row) => row.counts.n >= 30);
  const slopes: Slope[] = enough.flatMap(({ carrier, counts }) => {
    const [left, right] = [overall.get(carrier), lateRate(counts)];
    return left == null || right === null ? [] : [{ id: carrier, name: CARRIERS[carrier]!, left, right, strong: false }];
  });
  // Bright lines are airlines whose rank among those present here changes.
  const rank = (side: "left" | "right") => [...slopes].sort((a, b) => a[side] - b[side]).map((slope) => slope.id);
  const [before, after] = [rank("left"), rank("right")];
  slopes.forEach((slope) => { slope.strong = before.indexOf(slope.id) !== after.indexOf(slope.id); });
  const place = dest ? `${hub.iata}–${dest.iata}` : `From ${hub.iata}`;
  return (
    <>
      <SlopeChart
        slopes={slopes}
        leftTitle="Nationwide"
        rightTitle={place}
        summary={`Late rates nationwide and ${place}: ${slopes.map((s) => `${s.name} ${percent(s.left)} and ${percent(s.right)}`).join("; ")}.`}
        onSelect={(carrier) => open({ kind: "carrier", carrier })}
      />
      <p className="note">
        Actual late rates over all 22 months, {dest ? "not matched by month or time of day" : "not matched by route, month or time of day"}. Bright lines
        change rank. {rows.length > enough.length && "Airlines with under 30 flights here are left out."}
      </p>
      <DataTable
        caption={`Late rate by airline, ${place}`}
        columns={["Airline", "Flights here", "Late here", "Late nationwide"]}
        rows={rows.sort((a, b) => b.counts.n - a.counts.n).map(({ carrier, counts }) => ({
          key: carrier,
          cells: [CARRIERS[carrier], count(counts.n), percent(lateRate(counts)), percent(overall.get(carrier))],
          onSelect: () => open({ kind: "carrier", carrier }),
        }))}
      />
    </>
  );
}

export default function RankingView({ hub, route, dest, open }: ViewProps) {
  const file = useFile("national_rankings.json");
  const [mode, setMode] = useState<"all" | "pair">("all");
  if (file.status !== "ready") return <Status file={file} name="national_rankings.json" what="Airline comparisons" />;
  const national = file.data;
  const pairing = mode === "pair" && !dest;
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>
          {dest ? `Airlines on ${hub!.iata}–${dest.iata}` : hub ? `Airlines at ${hub.iata}` : pairing ? "Two airlines, like for like" : "Who is late less often than their rivals?"}
        </h2>
        {!dest && (
          <Segmented
            label="Comparison"
            options={[{ value: "all", label: "Every airline" }, { value: "pair", label: "Two airlines" }]}
            value={mode}
            onChange={setMode}
          />
        )}
      </div>
      {pairing ? <HeadToHeadPanel key={hub?.iata ?? "all"} national={national} hub={hub} route={route} open={open} />
        : hub ? <LocalSlope national={national} hub={hub} route={route} dest={dest} open={open} />
        : <GapChart national={national} open={open} />}
    </div>
  );
}
