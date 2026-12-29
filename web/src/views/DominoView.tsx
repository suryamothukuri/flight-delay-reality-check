import "./domino.css";
import { AxisBottom, AxisLeft } from "@visx/axis";
import { scaleLinear } from "@visx/scale";
import { AreaClosed, LinePath } from "@visx/shape";
import { useState } from "react";
import type { ViewProps } from "../app/types";
import dusk from "../assets/dusk-1600.avif";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { AirportLabel, Chain, HourPoint, Leg } from "../exports/types";
import { count, inWords, minutes, percent } from "../lib/format";
import { clockLabel, hourLabel, monthName, shortMonth } from "../lib/time";
import { DataTable } from "../ui/DataTable";
import { Figure } from "../ui/Figure";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";
import { useWidth } from "../ui/useWidth";
import { groupBy } from "../lib/groupBy";
import { axisTicks, blamedWords, chainNote, cityFinder, delayWords, inChart, isRegional, nextDay, oldCodes, openingChain, overnight, peakLabels, tiedPeaks } from "./dominoData";

type Metric = "avg_late_aircraft_delay" | "late_aircraft_min_share" | "delay_15_rate";
const METRICS: { value: Metric; label: string; title: string }[] = [
  { value: "avg_late_aircraft_delay", label: "Minutes inherited", title: "Minutes of delay from a late inbound aircraft, per completed flight" },
  { value: "late_aircraft_min_share", label: "Share of delay", title: "Late inbound aircraft as a share of all delay minutes" },
  { value: "delay_15_rate", label: "15+ min late", title: "Share of completed flights 15+ minutes late" },
];
const show = (metric: Metric, value: number | null) =>
  metric === "avg_late_aircraft_delay" ? `${minutes(value, 1)} min` : percent(value);

const HOURS = [5, 7, 9, 11, 13, 15, 17, 19, 21];

function Curve({ points, compare, metric, name, title }: { points: HourPoint[]; compare: HourPoint[] | null; metric: Metric; name: string; title: string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hour, setHour] = useState<number | null>(null);
  const height = width < 520 ? 260 : 330;
  const pad = { left: 46, right: 22, top: 14, bottom: 34 };
  const values = [...points, ...(compare ?? [])].map((point) => point[metric] ?? 0);
  const ticks = axisTicks(Math.max(...values));
  const x = scaleLinear({ domain: [5, 22], range: [pad.left, width - pad.right] });
  const y = scaleLinear({ domain: [0, ticks.at(-1)!], range: [height - pad.bottom, pad.top] });
  const line = (rows: HourPoint[]) => rows.filter((point) => point[metric] !== null);
  const at = points.find((point) => point.hour === hour);
  const other = compare?.find((point) => point.hour === hour);
  const plain = metric === "delay_15_rate";
  const amount = (value: number | null) => (metric === "avg_late_aircraft_delay" ? minutes(value, 1) : percent(value));
  const first = points[0];
  const peaks = tiedPeaks(points, (point) => point[metric], amount);
  const peakHours = inWords(peaks.map((point) => hourLabel(point.hour)));
  const highest = peaks[0]?.[metric] ?? null;
  const peakOthers = compare && inWords([...new Set(peaks.map((peak) => amount(compare.find((point) => point.hour === peak.hour)?.[metric] ?? null)))]);
  const labelText = (shown: HourPoint[]) => `${amount(highest)} at ${inWords(shown.map((point) => hourLabel(point.hour)))}`;
  // Bold 15 px text runs to about 9 px a character. The svg is as wide as the card, so labels may use the side margins.
  const labels = peakLabels(peaks.map((point) => x(point.hour)), (n) => labelText(peaks.slice(0, n)).length * 9, [0, width]);
  return (
    <div className="curve">
      <div className="curve-head">
        <p className="chart-title">{title}, by scheduled departure hour, 5 AM to 10 PM</p>
        <p className="peak">
          <Figure text={amount(highest)} />{" "}
          <span>
            {metric === "avg_late_aircraft_delay" && "minutes "}at {peakHours}
            {peakOthers ? `, against ${peakOthers} everywhere` : ", the highest in these hours"}
          </span>
        </p>
      </div>
      <div ref={ref}>
        <svg
          width={width}
          height={height}
          role="img"
          aria-label={`${name}, by scheduled departure hour from 5 AM to 10 PM. ${show(metric, first?.[metric] ?? null)} at ${hourLabel(first?.hour ?? 5)}, highest ${show(metric, highest)} at ${peakHours}.`}
          onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setHour(Math.max(5, Math.min(22, Math.round(x.invert(event.clientX - box.left)))));
          }}
          onPointerLeave={() => setHour(null)}
        >
          <AxisLeft
            scale={y}
            left={pad.left}
            tickValues={ticks}
            hideAxisLine
            hideTicks
            tickFormat={(value) => (metric === "avg_late_aircraft_delay" ? String(value) : percent(Number(value), 0))}
            tickComponent={({ x: tx, y: ty, formattedValue }) => <text x={tx} y={ty} dy={4} textAnchor="end" className="mono tick y-tick">{formattedValue}</text>}
          />
          {ticks.map((tick) => <line key={tick} x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)} className={tick === 0 ? "axis" : "grid"} />)}
          <AxisBottom
            scale={x}
            top={height - pad.bottom}
            tickValues={width < 640 ? HOURS.filter((_, i) => i % 2 === 0) : HOURS}
            hideAxisLine
            tickLength={6}
            tickLineProps={{ className: "axis" }}
            tickComponent={({ x: tx, y: ty, formattedValue }) => <text x={tx} y={ty} dy={10} textAnchor="middle" className="tick x-tick" data-hour={formattedValue}>{hourLabel(Number(formattedValue))}</text>}
          />
          <AreaClosed data={line(points)} x={(d) => x(d.hour)} y={(d) => y(d[metric]!)} yScale={y} className={plain ? "area" : "area aircraft"} />
          {hour !== null && <line x1={x(hour)} x2={x(hour)} y1={pad.top} y2={height - pad.bottom} className="cursor" />}
          {compare && <LinePath data={line(compare)} x={(d) => x(d.hour)} y={(d) => y(d[metric]!)} className="line-compare" />}
          <LinePath data={line(points)} x={(d) => x(d.hour)} y={(d) => y(d[metric]!)} className={plain ? "line-main" : "line-aircraft"} />
          {line(points).map((point) => (peaks.includes(point) || point.hour === hour || point.low_sample) && (
            <circle
              key={point.hour}
              cx={x(point.hour)}
              cy={y(point[metric]!)}
              r={6}
              className={`${plain ? "dot" : "dot aircraft"}${point.low_sample ? " hollow" : ""}`}
            />
          ))}
          {labels.map((label) => {
            const shown = label.peaks.map((i) => peaks[i]!);
            const hours = shown.map((point) => point.hour).join(" ");
            return (
              <text key={hours} x={label.x} y={y(Math.max(...shown.map((point) => point[metric]!))) - 13} textAnchor="middle" className="peak-label" data-hour={hours}>
                {labelText(shown)}
              </text>
            );
          })}
        </svg>
      </div>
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

/** One leg's planned and actual times, the turn before it, and the minutes blamed on the inbound plane. */
function LegCard({ leg, before, city }: { leg: Leg; before: Leg | undefined; city: (code: string) => string }) {
  const late = nextDay(leg);
  const time = (field: keyof ReturnType<typeof nextDay>) => <><b className="keep">{clockLabel(leg[field])}</b>{late[field] && <> <small className="keep">next day</small></>}</>;
  return (
    <section className="leg-card" aria-live="polite" aria-label={`Leg ${leg.leg}`}>
      <h3>Leg {leg.leg}, {city(leg.origin)} ({leg.origin}) to {city(leg.dest)} ({leg.dest})</h3>
      <dl>
        <div>
          <dt>Departure</dt>
          <dd><span>Scheduled {time("crs_dep")}</span><span>Actual {time("actual_dep")}</span><small>{delayWords(leg.dep_delay)}</small></dd>
        </div>
        <div>
          <dt>Arrival</dt>
          <dd><span>Scheduled {time("crs_arr")}</span><span>Actual {time("actual_arr")}</span><small>{delayWords(leg.arr_delay)}</small></dd>
        </div>
        <div>
          <dt>Turn before this leg</dt>
          {leg.ground_minutes_before === null ? <dd>None</dd> : (
            <dd><span>Planned <b className="mono">{leg.sched_ground_minutes_before}</b> min</span><span>Actual <b className="mono">{leg.ground_minutes_before}</b> min</span></dd>
          )}
        </div>
        <div className="blamed">
          <dt>Late inbound aircraft</dt>
          <dd><b>{blamedWords(leg, before)}</b></dd>
        </div>
      </dl>
    </section>
  );
}

function AircraftDay({ chains, names, labels, hub, dest }: { chains: Chain[]; names: Record<string, string>; labels: AirportLabel[] } & Pick<ViewProps, "hub" | "dest">) {
  const codesOf = (place: { iata: string; aliases: string | string[] } | null) => (place ? [place.iata, ...[place.aliases].flat().flatMap((codes) => codes.split(",")).filter(Boolean)] : []);
  const city = cityFinder(labels);
  const [id, setId] = useState(() => openingChain(chains, codesOf(hub), codesOf(dest)).id);
  // The second flight is the first that can inherit a delay.
  const [legNumber, setLegNumber] = useState(2);
  const chain = chains.find((item) => item.id === id) ?? chains[0]!;
  const leg = chain.legs.find((item) => item.leg === legNumber) ?? chain.legs[0]!;
  const before = (item: Leg) => chain.legs.find((other) => other.leg === item.leg - 1);
  const most = Math.max(...chain.legs.map((item) => item.arr_delay));
  const [year, month] = chain.year_month.split("-");
  const when = `${monthName(Number(month))} ${year}`;
  const group = (kind: Chain["kind"], title: string) => (
    <div>
      <h3>{title}</h3>
      {chains.filter((item) => item.kind === kind).map((item) => (
        <button
          key={item.id}
          type="button"
          className="stub"
          aria-pressed={item.id === chain.id}
          onClick={() => {
            setId(item.id);
            setLegNumber(2);
          }}
        >
          <span><b className="mono">{item.operating_carrier}</b> {names[item.operating_carrier]}{isRegional(item.operating_carrier) && <small>regional airline</small>}</span>
          <small>{shortMonth(item.year_month)}</small>
        </button>
      ))}
    </div>
  );
  const searched = [hub, dest].flatMap((place) => (place ? [{ codes: codesOf(place), label: `${place.municipality} (${place.iata})` }] : []));
  const note = chainNote(chains, chain, searched, city);
  return (
    <section className="aircraft-day">
      <img src={dusk} alt="" loading="lazy" />
      <h2>One aircraft, one day</h2>
      <div className="aircraft-body">
        <div className="chain-picker card">
          {group("snowball", "Delays that grew")}
          {group("recovery", "Delays that faded")}
        </div>
        <div className="chain card">
          <p className="chain-title">
            <b>{names[chain.operating_carrier]}</b>{isRegional(chain.operating_carrier) && ", a regional airline"}, on a {chain.weekday} in {when}
          </p>
          {note && <p className="chain-note">{note}</p>}
          <ol className="legs">
            {chain.legs.map((item) => {
              const inherited = Math.min(item.late_aircraft_delay, Math.max(0, item.arr_delay));
              const own = Math.max(0, item.arr_delay) - inherited;
              return (
                <li key={item.leg}>
                  <button type="button" aria-pressed={item.leg === leg.leg} onClick={() => setLegNumber(item.leg)}>
                    <span className="leg-bar">
                      <span className="leg-delay">
                        {item.arr_delay === 0 ? <small>on time</small> : <><b>{Math.abs(item.arr_delay)}</b> <small>min {item.arr_delay > 0 ? "late" : "early"}</small></>}
                      </span>
                      {own > 0 && <i className="own" style={{ height: `${(own / most) * 100}%` }} />}
                      {inherited > 0 && <i className="inherited" style={{ height: `${(inherited / most) * 100}%` }} />}
                    </span>
                    <span className="leg-route">
                      <b className="mono">{item.origin}–<wbr />{item.dest}</b>
                      <small className="leg-cities">{city(item.origin)} to {city(item.dest)}</small>
                      <small>Leg {item.leg}, <span className="keep">{clockLabel(item.crs_dep)}</span></small>
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          <ul className="legend">
            <li><i style={{ background: "var(--cause-late-aircraft)" }} aria-hidden="true" />Late inbound aircraft</li>
            <li><i style={{ background: "#a9a5c4" }} aria-hidden="true" />Other arrival delay, minutes</li>
          </ul>
          <LegCard leg={leg} before={before(leg)} city={city} />
          {oldCodes(chain.legs, labels).map(({ code, now, city }) => (
            <p key={code} className="note code-note"><b>{code}</b> is the {city} airport. Its code became <b>{now}</b> on August 18, 2026.</p>
          ))}
          <DataTable
            caption={`Every leg, ${names[chain.operating_carrier]}, ${when}`}
            columns={["Leg", "Scheduled departure", "Actual departure", "Scheduled arrival", "Actual arrival", "Arrived", "Planned turn", "Actual turn", "Late inbound aircraft"]}
            rows={chain.legs.map((item) => {
              const late = nextDay(item);
              const time = (field: keyof typeof late) => `${clockLabel(item[field])}${late[field] ? " next day" : ""}`;
              return {
                key: String(item.leg),
                cells: [
                  `${item.leg}, ${city(item.origin)} (${item.origin}) to ${city(item.dest)} (${item.dest})`, time("crs_dep"), time("actual_dep"), time("crs_arr"), time("actual_arr"), delayWords(item.arr_delay),
                  item.sched_ground_minutes_before === null ? "none" : `${item.sched_ground_minutes_before} min`,
                  item.ground_minutes_before === null ? "none" : `${item.ground_minutes_before} min`, blamedWords(item, before(item)),
                ],
              };
            })}
          />
        </div>
      </div>
      <p className="dusk-note">
        <span>
          Real {when} flights by one aircraft, a {chain.weekday}, in local times. These are clear examples picked by fixed
          rules, not typical days. Alaska-operated flights from January 1 to April 21, 2026 are left out of the search,
          because some of their tail numbers stand for two aircraft.
        </span>
      </p>
    </section>
  );
}

export default function DominoView({ airports, hub, dest }: ViewProps) {
  const file = useFile("domino_chains.json");
  const [metric, setMetric] = useState<Metric>("avg_late_aircraft_delay");
  const [chosen, setChosen] = useState<{ code: string; hub: string | null } | null>(null);
  if (file.status !== "ready") return <Status file={file} name="domino_chains.json" what="Aircraft delays" />;
  const allHours = records(file.data.hourly_curve);
  const everywhere = allHours.filter(inChart);
  const byHub = groupBy(records(file.data.hub_curves), (point) => point.iata!);
  // The site-wide airport is the default until another one is picked here.
  const fallback = hub && byHub.has(hub.iata) ? hub.iata : "ALL";
  const code = chosen && chosen.hub === (hub?.iata ?? null) ? chosen.code : fallback;
  const everyHour = byHub.get(code) ?? allHours;
  const points = everyHour.filter(inChart);
  const name = code === "ALL" ? "All airports" : code;
  const info = METRICS.find((item) => item.value === metric)!;
  const night = overnight(everyHour, metric);
  return (
    <div className="domino">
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
        {hub && !byHub.has(hub.iata) && <p className="note">Hourly curves cover the five busiest airports, so {hub.iata} is not among them.</p>}
        <div className="card curve-card">
          <Curve points={points} compare={code === "ALL" ? null : everywhere} metric={metric} name={name} title={info.title} />
          <p className="note overnight">
            The chart and table cover flights scheduled to leave from 5:00 AM to 10:59 PM. {count(night.flights)} overnight
            flights are left out.
            {night.higher && ` One overnight hour is higher: ${show(metric, night.higher[metric])} at ${hourLabel(night.higher.hour)}, on ${count(night.higher.n)} flights.`}
          </p>
          <DataTable
            caption={`${name}, by departure hour, 5 AM to 10 PM`}
            columns={["Hour", "Flights", ...METRICS.map((item) => item.label)]}
            rows={points.map((point) => ({ key: String(point.hour), cells: [hourLabel(point.hour), count(point.n), ...METRICS.map((item) => show(item.value, point[item.value]))] }))}
          />
        </div>
      </div>
      <AircraftDay key={`${hub?.iata} ${dest?.iata}`} chains={file.data.chains} names={airports.metadata.carrier_names} labels={records(airports.airport_labels)} hub={hub} dest={dest} />
    </div>
  );
}
