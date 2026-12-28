import { AxisBottom, AxisLeft } from "@visx/axis";
import { scaleLinear } from "@visx/scale";
import { LinePath } from "@visx/shape";
import { useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { Chain, HourPoint, Leg } from "../exports/types";
import { count, minutes, percent } from "../lib/format";
import { hourLabel, shortMonth } from "../lib/time";
import { DataTable } from "../ui/DataTable";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";
import { useWidth } from "../ui/useWidth";
import { groupBy } from "../lib/groupBy";

type Metric = "avg_late_aircraft_delay" | "late_aircraft_min_share" | "delay_15_rate";
const METRICS: { value: Metric; label: string; title: string }[] = [
  { value: "avg_late_aircraft_delay", label: "Minutes inherited", title: "Minutes of delay from a late inbound aircraft, per completed flight" },
  { value: "late_aircraft_min_share", label: "Share of delay", title: "Late inbound aircraft as a share of all delay minutes" },
  { value: "delay_15_rate", label: "15+ min late", title: "Share of completed flights 15+ minutes late" },
];
const show = (metric: Metric, value: number | null) =>
  metric === "avg_late_aircraft_delay" ? `${minutes(value, 1)} min` : percent(value);

function Curve({ points, compare, metric, name }: { points: HourPoint[]; compare: HourPoint[] | null; metric: Metric; name: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hour, setHour] = useState<number | null>(null);
  const height = 300;
  const pad = { left: 52, right: 26, top: 16, bottom: 34 };
  const values = [...points, ...(compare ?? [])].map((point) => point[metric] ?? 0);
  const x = scaleLinear({ domain: [5, 22], range: [pad.left, width - pad.right] });
  const y = scaleLinear({ domain: [0, Math.max(...values) * 1.08], range: [height - pad.bottom, pad.top], nice: true });
  const line = (rows: HourPoint[]) => rows.filter((point) => point[metric] !== null);
  const at = points.find((point) => point.hour === hour);
  const other = compare?.find((point) => point.hour === hour);
  const [first, last] = [points[0], points.reduce((a, b) => ((b[metric] ?? 0) > (a[metric] ?? 0) ? b : a), points[0]!)];
  return (
    <div className="curve" ref={ref}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={`${name}, by scheduled departure hour. ${show(metric, first?.[metric] ?? null)} at ${hourLabel(first?.hour ?? 5)}, highest ${show(metric, last[metric])} at ${hourLabel(last.hour)}.`}
        onPointerMove={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          setHour(Math.max(5, Math.min(22, Math.round(x.invert(event.clientX - box.left)))));
        }}
        onPointerLeave={() => setHour(null)}
      >
        <AxisLeft
          scale={y}
          left={pad.left}
          numTicks={4}
          hideAxisLine
          hideTicks
          tickFormat={(value) => (metric === "avg_late_aircraft_delay" ? String(value) : percent(Number(value), 0))}
          tickComponent={({ x: tx, y: ty, formattedValue }) => <text x={tx} y={ty} dy={4} textAnchor="end" className="mono tick">{formattedValue}</text>}
        />
        {y.ticks(4).map((tick) => <line key={tick} x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? "axis" : "grid"} />)}
        <AxisBottom
          scale={x}
          top={height - pad.bottom}
          tickValues={width < 520 ? [6, 10, 14, 18, 22] : [6, 8, 10, 12, 14, 16, 18, 20, 22]}
          hideAxisLine
          hideTicks
          tickComponent={({ x: tx, y: ty, formattedValue }) => <text x={tx} y={ty} dy={8} textAnchor="middle" className="tick">{hourLabel(Number(formattedValue))}</text>}
        />
        {hour !== null && <line x1={x(hour)} x2={x(hour)} y1={pad.top} y2={height - pad.bottom} className="cursor" />}
        {compare && <LinePath data={line(compare)} x={(d) => x(d.hour)} y={(d) => y(d[metric]!)} className="line-compare" />}
        <LinePath data={line(points)} x={(d) => x(d.hour)} y={(d) => y(d[metric]!)} className={metric === "delay_15_rate" ? "line-main" : "line-aircraft"} />
        {line(points).map((point) => (
          <circle
            key={point.hour}
            cx={x(point.hour)}
            cy={y(point[metric]!)}
            r={point.hour === hour ? 5.5 : 3.5}
            className={`${metric === "delay_15_rate" ? "dot" : "dot aircraft"}${point.low_sample ? " hollow" : ""}`}
          />
        ))}
      </svg>
      <p className="readline" aria-live="polite">
        {at ? (
          <>
            <b>{hourLabel(at.hour)}</b> {name}: <b className="mono">{show(metric, at[metric])}</b>, {count(at.n)} flights
            {other && <>. All airports: <b className="mono">{show(metric, other[metric])}</b></>}
          </>
        ) : compare ? <>Solid line: {name}. Dashed line: all airports.</> : "Point at an hour for its numbers."}
      </p>
    </div>
  );
}

const delayWords = (value: number) => (value > 0 ? `${value} min late` : value < 0 ? `${-value} min early` : "on time");

function legStory(leg: Leg): string {
  const ground = leg.ground_minutes_before === null ? "First flight of the day." : `${leg.ground_minutes_before} minutes on the ground before it.`;
  const cause = leg.late_aircraft_delay > 0 ? ` The airline put ${leg.late_aircraft_delay} of those minutes down to the late inbound aircraft.` : "";
  return `${leg.origin} to ${leg.dest}, scheduled ${leg.crs_dep}. ${ground} It left ${delayWords(leg.dep_delay)} and landed ${delayWords(leg.arr_delay)}.${cause}`;
}

function AircraftDay({ chains, names }: { chains: Chain[]; names: Record<string, string> }) {
  const [id, setId] = useState(chains[0]!.id);
  const [legNumber, setLegNumber] = useState(1);
  const chain = chains.find((item) => item.id === id) ?? chains[0]!;
  const leg = chain.legs.find((item) => item.leg === legNumber) ?? chain.legs[0]!;
  const most = Math.max(...chains.flatMap((item) => item.legs.map((each) => each.arr_delay)));
  const group = (kind: Chain["kind"], title: string) => (
    <div>
      <h4>{title}</h4>
      {chains.filter((item) => item.kind === kind).map((item) => (
        <button
          key={item.id}
          type="button"
          className="stub"
          aria-pressed={item.id === chain.id}
          onClick={() => {
            setId(item.id);
            setLegNumber(1);
          }}
        >
          <b className="mono">{item.operating_carrier}</b> {names[item.operating_carrier]} <small>{shortMonth(item.year_month)}</small>
        </button>
      ))}
    </div>
  );
  return (
    <section className="aircraft-day">
      <h3>One aircraft, one day</h3>
      <div className="aircraft-body">
        <div className="chain-picker">
          {group("snowball", "Delays that grew")}
          {group("recovery", "Delays that faded")}
        </div>
        <div>
          <ol className="legs">
            {chain.legs.map((item) => {
              const inherited = Math.min(item.late_aircraft_delay, Math.max(0, item.arr_delay));
              const own = Math.max(0, item.arr_delay) - inherited;
              return (
                <li key={item.leg}>
                  <button type="button" aria-pressed={item.leg === leg.leg} onClick={() => setLegNumber(item.leg)}>
                    <span className="leg-bar" aria-hidden="true">
                      <i className="own" style={{ height: `${(own / most) * 100}%` }} />
                      <i className="inherited" style={{ height: `${(inherited / most) * 100}%` }} />
                    </span>
                    <b className="mono leg-delay">{item.arr_delay > 0 ? `+${item.arr_delay}` : minutes(item.arr_delay)}</b>
                    <span className="leg-route">
                      <small>Leg {item.leg}</small>
                      <span className="mono">{item.origin}–<wbr />{item.dest}</span>
                      <small className="mono">{item.crs_dep}</small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <ul className="legend">
            <li><i style={{ background: "var(--cause-late-aircraft)" }} aria-hidden="true" />Late inbound aircraft</li>
            <li><i style={{ background: "var(--control)" }} aria-hidden="true" />Other arrival delay, minutes</li>
          </ul>
          <p className="readline" aria-live="polite">{legStory(leg)}</p>
        </div>
      </div>
      <p className="note">
        Real {shortMonth(chain.year_month)} flights by one aircraft, a {chain.weekday}. These are clear examples picked by fixed rules, not
        typical days. Alaska-operated flights from January 1 to April 21, 2026 are left out of the search, because some of
        their tail numbers stand for two aircraft.
      </p>
    </section>
  );
}

export default function DominoView({ airports, hub }: ViewProps) {
  const file = useFile("domino_chains.json");
  const [metric, setMetric] = useState<Metric>("avg_late_aircraft_delay");
  const [chosen, setChosen] = useState<{ code: string; hub: string | null } | null>(null);
  if (file.status !== "ready") return <Status file={file} name="domino_chains.json" what="Aircraft delays" />;
  const inDay = (point: HourPoint) => point.hour >= 5 && point.hour <= 22;
  const everywhere = records(file.data.hourly_curve).filter(inDay);
  const byHub = groupBy(records(file.data.hub_curves).filter(inDay), (point) => point.iata!);
  // The site-wide airport is the default until another one is picked here.
  const fallback = hub && byHub.has(hub.iata) ? hub.iata : "ALL";
  const code = chosen && chosen.hub === (hub?.iata ?? null) ? chosen.code : fallback;
  const points = byHub.get(code) ?? everywhere;
  const name = code === "ALL" ? "All airports" : code;
  const info = METRICS.find((item) => item.value === metric)!;
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>Late planes make later planes late</h2>
      </div>
      <div className="controls">
        <Segmented
          label="Airport"
          options={[{ value: "ALL", label: "All airports" }, ...[...byHub.keys()].map((iata) => ({ value: iata, label: iata, code: true }))]}
          value={code}
          onChange={(value) => setChosen({ code: value, hub: hub?.iata ?? null })}
        />
        <Segmented label="Measure" options={METRICS} value={metric} onChange={setMetric} />
      </div>
      <p className="chart-title">{info.title}, by scheduled departure hour</p>
      <Curve points={points} compare={code === "ALL" ? null : everywhere} metric={metric} name={name} />
      {hub && !byHub.has(hub.iata) && <p className="note">Hourly curves cover the five busiest airports, so {hub.iata} is not among them.</p>}
      <DataTable
        caption={`${name}, by departure hour`}
        columns={["Hour", "Flights", ...METRICS.map((item) => item.label)]}
        rows={points.map((point) => ({ key: String(point.hour), cells: [hourLabel(point.hour), count(point.n), ...METRICS.map((item) => show(item.value, point[item.value]))] }))}
      />
      <AircraftDay chains={file.data.chains} names={airports.metadata.carrier_names} />
    </div>
  );
}
