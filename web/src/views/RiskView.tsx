import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { Counts, Destination, Hub, ModelFile, RiskTarget } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, inWords, percent, percentRange, points } from "../lib/format";
import { flightsIn, oneIn, roughly } from "../lib/odds";
import { lateRate, sumCounts } from "../lib/rates";
import { hourLabel, MONTHS, WEEKDAYS, windowForHour, windowInfo } from "../lib/time";
import { cityOf } from "../query/places";
import { carrierOn, carriersOn, sameEnds } from "../app/trip";
import type { UrlState } from "../app/urlState";
import { hourOf } from "../app/useTripScore";
import { scoreTrip, type Trip } from "../model/risk";
import { Canvas, CHART_TEXT, TOOLTIP } from "../ui/Canvas";
import { DataTable } from "../ui/DataTable";
import { Figure } from "../ui/Figure";
import { Picker } from "../ui/Picker";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";
import { longDate } from "./rankingData";
import "./risk.css";
import { brokePattern, chance, oddsInWords, pointsFor, pointsInWords, SWITCHES, trustInWords, type Switch } from "./riskPoints";

const TARGETS: { value: RiskTarget; label: string }[] = [
  { value: "is_delay_15", label: "15+ min late" },
  { value: "is_severe_3hr_or_cancel", label: "3+ hours late or canceled" },
];

/** How two airlines moved after the model's training year. */
function ShiftHint({ carrier }: { carrier: string | null }) {
  const file = useFile("national_rankings.json");
  if (!file.data) return <Status file={file} name="national_rankings.json" what="2026 changes" />;
  const rows = file.data.metadata.matched.inter_island.carriers;
  return (
    <aside className="shift card">
      <div>
        <h3>2025 baseline pattern</h3>
        <p>The airline factor learned only from 2025. Two airlines have since moved against their rivals on shared routes.</p>
      </div>
      <div>
        <table className="plain">
          <thead><tr><th scope="col">Points more often late than rivals</th><th scope="col">Jan–Oct 2025</th><th scope="col">Jan–Oct 2026</th></tr></thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.carrier} className={row.carrier === carrier ? "strong" : undefined}>
                <th scope="row"><b className="mono">{row.carrier}</b> {CARRIERS[row.carrier]}</th>
                <td>{points(row.excluding_inter_island_jan_oct_2025)}</td>
                <td>{points(row.excluding_inter_island_jan_oct_2026)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="note">Both rows exclude flights between Hawaiian islands.</p>
      </div>
    </aside>
  );
}

/** The first entry in each list: nothing chosen. */
const AVERAGE = { value: "", label: "Average" };

const SWITCH_NAMES: Record<Switch, string> = { departure_hour: "Hour", month: "Month", carrier: "Airline", day_of_week: "Weekday" };

function Estimator({ model, airports, hub, route, dest, url, go }: { model: ModelFile } & ViewProps) {
  const national = useFile("national_rankings.json");
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const destinations = useMemo(() => (route ? [...records(route.destinations)].sort((a, b) => b.n - a.n) : []), [route]);
  const flown = useMemo(() => (route ? carriersOn(route, dest?.dest_id ?? null) : []), [route, dest]);
  // Anything the traveler has not chosen stays null: an average choice, with its switch off.
  const { month, weekday } = url;
  const carrier = route && dest ? carrierOn(route, dest.dest_id, url.carrier) : url.carrier;
  const missing = url.carrier !== carrier ? url.carrier : null;
  const hour = hourOf(url);
  const trip = hub && dest && {
    carrier, originId: hub.airport_id, destId: dest.dest_id, month, weekday, hour, distance: dest.distance,
  };
  // Airlines that stopped flying before the data ends, such as Spirit.
  const ended = new Map(national.data ? records(national.data.marketing.overall).filter((row) => row.partial_window).map((row) => [row.carrier, longDate(row.last_flight_date)]) : []);
  const flip = (feature: Switch, on: boolean) =>
    setOff((now) => {
      const next = new Set(now);
      if (on) next.delete(feature);
      else next.add(feature);
      return next;
    });
  /** A new choice in a field always counts, even if its switch was off. */
  const pick = (feature: Switch, change: Parameters<typeof go>[0]) => {
    flip(feature, true);
    go(change);
  };
  const text = (value: number | null) => (value === null ? "" : String(value));
  const number = (value: string) => (value === "" ? null : Number(value));
  const airlines = flown.length
    ? flown.map((row) => ({ value: row.carrier, code: row.carrier, label: CARRIERS[row.carrier]!, note: ended.has(row.carrier) ? `ended ${ended.get(row.carrier)}` : `${count(row.n)} ${row.n === 1 ? "flight" : "flights"}` }))
    : Object.entries(CARRIERS).map(([code, name]) => ({ value: code, code, label: name, note: ended.has(code) ? `ended ${ended.get(code)}` : undefined }));
  return (
    <>
      <div className="fields">
        <Picker label="From" value={hub?.iata ?? null} onChange={(iata) => go({ origin: iata, dest: null })}
          options={airports.airports.map((item) => ({ value: item.iata, code: item.iata, label: item.municipality }))} />
        <Picker label="To" value={dest?.iata ?? null} placeholder={hub ? "Choose" : "From first"} onChange={(iata) => go({ dest: iata })}
          options={destinations.map((item) => ({ value: item.iata, code: item.iata, label: cityOf(item) }))} />
        <Picker label="Airline" value={carrier ?? ""} onChange={(code) => pick("carrier", { carrier: code || null })} options={[AVERAGE, ...airlines]} />
        <Picker label="Month" value={text(month)} onChange={(value) => pick("month", { month: number(value) })}
          options={[AVERAGE, ...MONTHS.map((name, i) => ({ value: String(i + 1), label: name }))]} />
        <Picker label="Weekday" value={text(weekday)} onChange={(value) => pick("day_of_week", { weekday: number(value) })}
          options={[AVERAGE, ...WEEKDAYS.map((name, i) => ({ value: String(i + 1), label: name }))]} />
        <Picker label="Scheduled departure" value={text(hour)} onChange={(value) => pick("departure_hour", { hour: number(value), window: value === "" ? null : windowForHour(Number(value)) })}
          options={[AVERAGE, ...Array.from({ length: 24 }, (_, i) => ({ value: String(i), label: hourLabel(i) }))]} />
      </div>
      {missing && (
        <p className="fallback" role="status">
          {CARRIERS[missing]} does not fly {hub?.iata}–{dest?.iata} in this data, so this estimate uses an average airline.
        </p>
      )}
      {trip ? (
        <Estimate model={model} trip={trip} off={off} flip={flip} reset={() => setOff(new Set())} hub={hub} dest={dest} url={url} ended={carrier ? ended.get(carrier) : undefined}
          record={sumCounts(route ? records(route.carriers).filter((row) => row.dest_id === dest.dest_id) : [])} />
      ) : hub && !route ? (
        <p className="status" role="status">Loading flights from {hub.iata}</p>
      ) : (
        <div className="status">
          <p>
            {hub && sameEnds(hub, url)
              ? `From and To are both ${hub.iata}. Choose a different destination to get an estimate.`
              : hub && url.dest
                ? `No nonstop flights from ${hub.iata} to ${url.dest} in this data. Choose another destination.`
                : "Choose where you are flying from and to."}
          </p>
          {!hub && <button type="button" className="quiet" onClick={() => go({ origin: "ORD", dest: "AUS" })}>Try Chicago to Austin</button>}
        </div>
      )}
      <ShiftHint carrier={carrier} />
    </>
  );
}

interface EstimateProps {
  model: ModelFile;
  trip: Trip;
  off: ReadonlySet<string>;
  flip(feature: Switch, on: boolean): void;
  reset(): void;
  hub: Hub;
  dest: Destination;
  url: UrlState;
  /** The airline's last day of flights, if it stopped. */
  ended: string | undefined;
  /** What really happened on this route, all airlines and dates together. */
  record: Counts;
}

/** Both chances and the four switches. Everything here follows from the factors that scoreTrip returns. */
function Estimate({ model, trip, off: switched, flip, reset, hub, dest, url, ended, record }: EstimateProps) {
  const chosen: Record<Switch, string | null> = {
    departure_hour: trip.hour === null ? null : hourLabel(trip.hour),
    month: trip.month === null ? null : MONTHS[trip.month - 1]!,
    carrier: trip.carrier === null ? null : CARRIERS[trip.carrier]!,
    day_of_week: trip.weekday === null ? null : WEEKDAYS[trip.weekday - 1]!,
  };
  const open = SWITCHES.filter((feature) => chosen[feature] === null);
  /** Choices made, then switched off by hand. */
  const muted = SWITCHES.filter((feature) => chosen[feature] !== null && switched.has(feature));
  const off = new Set<string>([...open, ...muted]);
  const score = (target: RiskTarget) => {
    const { factors } = scoreTrip(model.risk_breakdown, target, trip);
    const { intercept } = model.risk_breakdown.targets[target];
    return { factors, intercept, now: chance(intercept, factors, off) };
  };
  const late = score("is_delay_15");
  const severe = score("is_severe_3hr_or_cancel");
  const factor = (feature: string) => late.factors.find((item) => item.feature === feature)!;
  const named = (features: Switch[]) => inWords(features.map((feature) => SWITCH_NAMES[feature].toLowerCase()));
  const real = record.completed_n >= 30 ? lateRate(record) : null;
  const odds = (value: number) => (
    <dd><Figure text={oneIn(value)} /><small><data value={value.toFixed(5)}>{roughly(value)}</data></small></dd>
  );
  return (
    <div className="estimate">
      <div>
        <dl data-estimate>
          <div className="big"><dt>chance of landing 15+ minutes late</dt>{odds(late.now)}</div>
          <div className="second"><dt>chance of 3+ hours late or canceled</dt>{odds(severe.now)}</div>
        </dl>
        <p role="status" className="averaged">
          {open.length > 0 && <>You have not chosen {open.length === 1 ? "one thing" : `${open.length} things`}, so this uses an average {named(open)}. </>}
          {muted.length > 0 && (
            <>
              Switched off: {named(muted)}. With every choice on, it is {roughly(chance(late.intercept, late.factors, new Set()))}.{" "}
              <button type="button" className="link" onClick={reset}>Switch all on</button>
            </>
          )}
        </p>
        {real !== null && (
          <p>
            On record, {flightsIn(real)} on {hub.iata}–{dest.iata} ({percent(real)}) landed late. The model knows each airport
            but not this exact route, so its baseline can differ.
          </p>
        )}
        <p className="note">
          {url.window && trip.hour === windowInfo(url.window).representativeHour && <>{hourLabel(trip.hour)} stands in for {windowInfo(url.window).hours}. </>}
          {ended && <>{chosen.carrier}'s flights ended {ended}, so this describes a flight you can no longer book. </>}
          {late.factors.some((item) => !item.listed) && <>2025 had no flights for one of these choices, so it counts as average (0.0). </>}
          A guess from past patterns. It knows nothing about the weather or air traffic on the day.
        </p>
      </div>
      <div className="factors">
        <h3>What moves the 15<span className="plus">+</span> minute estimate</h3>
        <p>Switch one off to see an average choice in its place.</p>
        <ul className="card">
          {SWITCHES.map((feature) => {
            const on = !off.has(feature);
            const { logOdds } = factor(feature);
            const set = chosen[feature] !== null;
            const effect = pointsInWords(pointsFor(late.intercept, late.factors, off, feature));
            return (
              <li key={feature} data-factor={feature} className={on ? undefined : set ? "off" : "unset"}>
                <span id={`switch-${feature}`}>{SWITCH_NAMES[feature]}</span>
                <button type="button" role="switch" className="switch" aria-checked={on} aria-labelledby={`switch-${feature}`} aria-describedby={`points-${feature}`} disabled={!set} onClick={() => flip(feature, !on)} />
                <div>
                  <b>{chosen[feature] ?? "Average"}</b>
                  {feature === "carrier" && set && <em>2025 baseline pattern</em>}
                </div>
                <p id={`points-${feature}`}>{on ? <><span className="mono">×{Math.exp(logOdds).toFixed(2)}</span> odds, {effect}</> : set ? <>Average used. Switched on, {effect}</> : <>Not chosen. Pick one above to see its effect.</>}</p>
              </li>
            );
          })}
        </ul>
        <p>
          Points do not add up. Each one compares that switch on and off with the others left as they are now, and the
          same odds move a middling chance more than a very low or very high one.
        </p>
        <p>
          Fixed for this route: leaving from {hub.iata} {oddsInWords(factor("origin_airport_id").logOdds)}, going
          to {dest.iata} {oddsInWords(factor("dest_airport_id").logOdds)}, and flying {count(dest.distance)} {dest.distance === 1 ? "mile" : "miles"} {oddsInWords(factor("distance").logOdds)}.
        </p>
        <p className="note">Odds compared with the average 2025 flight. These are associations, not causes.</p>
      </div>
    </div>
  );
}

function Blame({ model }: { model: ModelFile }) {
  const metrics = records(model.metrics);
  const gains = records(model.ablation);
  const rows = TARGETS.flatMap(({ value: target, label }) =>
    (["logistic", "boosted"] as const).map((name) => {
      const total = metrics.find((row) => row.target === target && row.model === name && row.features === "all")!.brier_skill;
      const gain = (added: "alone" | "last") =>
        gains.find((row) => row.target === target && row.model === name && row.group === "carrier" && row.added === added)!.brier_skill_gain / total;
      const range = [gain("alone"), gain("last")].sort((a, b) => a - b) as [number, number];
      return { target, label, name, total, range };
    }),
  );
  const late = rows.filter((row) => row.target === "is_delay_15");
  return (
    <>
      <p className="lede">
        For ordinary delays, knowing the airline adds only{" "}
        <b className="mono">{percentRange(Math.min(...late.map((row) => row.range[0])), Math.max(...late.map((row) => row.range[1])))}</b> of what these models can predict. Route, month,
        weekday and hour do almost all the work.
      </p>
      <div className="card risk-card">
        <p className="chart-title">What each model's skill comes from</p>
        <div className="blame">
        {rows.map((row) => (
          <div key={`${row.target}-${row.name}`} className="blame-row">
            <span>{row.label}<small>{row.name === "logistic" ? "Logistic" : "Boosted"} model</small></span>
            <span className="blame-bar" aria-hidden="true">
              <i className="sure" style={{ width: `${row.range[0] * 100}%` }} />
              <i className="maybe" style={{ width: `${(row.range[1] - row.range[0]) * 100}%` }} />
              <i className="rest" />
            </span>
            <span><b className="mono">{percentRange(...row.range)}</b> airline</span>
          </div>
        ))}
        </div>
        <ul className="legend">
          <li><i className="sure" aria-hidden="true" />Airline, lower figure</li>
          <li><i className="maybe" aria-hidden="true" />Airline, up to the higher figure</li>
          <li><i className="rest" aria-hidden="true" />Schedule: route, month, weekday, hour</li>
        </ul>
      </div>
      <p className="note">
        This is a share of the models' skill, not of delays. The two figures come from adding the airline first and adding
        it last. Even the best model removes only {percent(rows[1]!.total)} of the error in guessing ordinary delays, because most of what
        delays a flight is not known at booking.
      </p>
      <DataTable
        caption="The airline's share of model skill"
        columns={["Outcome", "Model", "Total skill", "Airline, low", "Airline, high"]}
        rows={rows.map((row) => ({ key: `${row.target}-${row.name}`, cells: [row.label, row.name, percent(row.total), percent(row.range[0]), percent(row.range[1])] }))}
      />
    </>
  );
}

/** The logistic model and every prediction. 3.4:1 on white; the airline and the outcome stay navy. */
const BLUE = "#2b87c9";

const DRIFT = [
  { slice: "2026-09", label: "September 2026" },
  { slice: "WN", label: "Southwest" },
  { slice: "NK", label: "Spirit, until May 1" },
];

function Calibration({ model }: { model: ModelFile }) {
  const [target, setTarget] = useState<RiskTarget>("is_delay_15");
  const rows = useMemo(() => records(model.calibration).filter((row) => row.target === target && row.model !== "dummy"), [model, target]);
  const option = useMemo(() => {
    const top = Math.ceil(Math.max(...rows.flatMap((row) => [row.mean_predicted_rate, row.observed_rate])) * 20 + 0.2) / 20;
    const axis = (name: string, gap: number) => ({
      type: "value", min: 0, max: top, name, nameLocation: "middle", nameGap: gap,
      nameTextStyle: { color: CHART_TEXT.muted, fontFamily: CHART_TEXT.sans, fontSize: 14 },
      axisLabel: { color: CHART_TEXT.muted, fontFamily: CHART_TEXT.mono, fontSize: 12, formatter: (value: number) => percent(value, 0) },
      splitLine: { lineStyle: { color: CHART_TEXT.line, opacity: 0.6 } },
    });
    const series = (name: string, label: string, solid: boolean) => ({
      name: label, type: "line", symbol: "circle", symbolSize: 10,
      lineStyle: { color: solid ? CHART_TEXT.ink : BLUE, width: 3, type: solid ? "solid" : "dashed" },
      itemStyle: { color: solid ? CHART_TEXT.ink : CHART_TEXT.ground, borderColor: solid ? CHART_TEXT.ink : BLUE, borderWidth: 3 },
      data: rows.filter((row) => row.model === name).map((row) => [row.mean_predicted_rate, row.observed_rate, row.bin, row.n]),
    });
    return {
      animation: false,
      grid: { left: 64, right: 16, top: 16, bottom: 56 },
      xAxis: axis("Predicted", 32),
      yAxis: axis("Actually happened", 46),
      tooltip: {
        ...TOOLTIP,
        formatter: ({ seriesName, data }: { seriesName: string; data: number[] }) =>
          `<b>${seriesName}, group ${data[2]} of 10</b><br>Predicted ${percent(data[0])}<br>Happened ${percent(data[1])}<br>${count(data[3])} flights`,
      },
      series: [
        { type: "line", silent: true, symbol: "none", data: [[0, 0], [top, top]], lineStyle: { color: CHART_TEXT.control, width: 1 }, tooltip: { show: false } },
        series("logistic", "Logistic", false),
        series("boosted", "Boosted", true),
      ],
    };
  }, [rows]);
  const slices = records(model.slices).filter((row) => row.target === target && row.model === "boosted");
  const drift = DRIFT.flatMap((item) => {
    const row = slices.find((slice) => slice.slice === item.slice);
    return row && brokePattern(row) ? [{ ...item, row }] : [];
  });
  const boosted = rows.filter((row) => row.model === "boosted");
  const most = Math.max(...drift.flatMap(({ row }) => [row.observed_rate, row.mean_predicted_rate])) * 1.1;
  return (
    <>
      <div className="controls">
        <Segmented label="Outcome" options={TARGETS} value={target} onChange={setTarget} />
      </div>
      <p className="lede">{trustInWords(boosted, target === "is_delay_15" ? "late" : "3+ hours late or canceled")}</p>
      <div className="card risk-card accuracy">
        <div>
          <div className="accuracy-head">
            <h3>Predicted against what happened</h3>
            <ul className="legend">
              <li><i className="line boosted" aria-hidden="true" />Boosted</li>
              <li><i className="line logistic" aria-hidden="true" />Logistic</li>
              <li><i className="line perfect" aria-hidden="true" />Perfect</li>
            </ul>
          </div>
          <Canvas
            option={option}
            height={400}
            label={`Calibration on January to October 2026: predicted against actual rates in 10 groups for two models. ${boosted.map((row) => `${percent(row.mean_predicted_rate)} predicted, ${percent(row.observed_rate)} happened`).join("; ")}.`}
          />
          <p className="note">Flights of January to October 2026, in 10 equal groups from lowest to highest predicted risk. On the thin gray diagonal, predictions match reality.</p>
        </div>
        <div className="broke">
          <h3>Where 2026 broke the 2025 pattern</h3>
          {!drift.length && <p>None of the groups we checked missed by enough to matter.</p>}
          <ul className="drift">
            {drift.map(({ slice, label, row }) => (
              <li key={slice}>
                <span>{label}</span>
                <span className="drift-track" aria-hidden="true">
                  <i className="bar" style={{ left: `${(Math.min(row.observed_rate, row.mean_predicted_rate) / most) * 100}%`, width: `${(Math.abs(row.observed_rate - row.mean_predicted_rate) / most) * 100}%` }} />
                  <i className="was" style={{ left: `${(row.mean_predicted_rate / most) * 100}%` }} />
                  <i className="now" style={{ left: `${(row.observed_rate / most) * 100}%` }} />
                </span>
                <span><b className="mono">{percent(row.mean_predicted_rate)}</b> predicted, <b className="mono">{percent(row.observed_rate)}</b> happened</span>
              </li>
            ))}
          </ul>
          <p className="note">Boosted model, listed only if it missed by a fifth or more.{drift.length > 0 && " The blue ring is the prediction and the navy dot is what happened."}</p>
        </div>
      </div>
      <DataTable
        caption="Calibration by group"
        columns={["Group", "Model", "Predicted", "Happened", "Flights"]}
        rows={rows.map((row) => ({ key: `${row.model}-${row.bin}`, cells: [row.bin, row.model, percent(row.mean_predicted_rate), percent(row.observed_rate), count(row.n)] }))}
      />
    </>
  );
}

export default function RiskView(props: ViewProps) {
  const file = useFile("model_eval.json");
  const [mode, setMode] = useState<"estimate" | "blame" | "calibration">("estimate");
  if (file.status !== "ready") return <Status file={file} name="model_eval.json" what="The risk model" />;
  const titles = { estimate: "What is the baseline risk of a trip?", blame: "How much does the airline explain?", calibration: "Can you trust the model?" };
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>{titles[mode]}</h2>
        <Segmented
          label="Section"
          options={[{ value: "estimate", label: "Estimate a trip" }, { value: "blame", label: "Airline or schedule" }, { value: "calibration", label: "Accuracy" }]}
          value={mode}
          onChange={setMode}
        />
      </div>
      {mode === "estimate" ? <Estimator model={file.data} {...props} /> : mode === "blame" ? <Blame model={file.data} /> : <Calibration model={file.data} />}
    </div>
  );
}
