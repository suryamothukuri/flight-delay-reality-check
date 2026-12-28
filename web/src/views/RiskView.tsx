import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { ModelFile, RiskTarget } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, percent, percentRange, points } from "../lib/format";
import { hourLabel, MONTHS, WEEKDAYS, windowForHour, windowInfo } from "../lib/time";
import { busiestCarrier } from "../app/trip";
import { scoreTrip, type Factor } from "../model/risk";
import { Canvas, CHART_TEXT, TOOLTIP } from "../ui/Canvas";
import { DataTable } from "../ui/DataTable";
import { Flap } from "../ui/Flap";
import { Picker } from "../ui/Picker";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";

const TARGETS: { value: RiskTarget; label: string }[] = [
  { value: "is_delay_15", label: "15+ min late" },
  { value: "is_severe_3hr_or_cancel", label: "3+ hours late or canceled" },
];

/** How two airlines moved after the model's training year. */
function ShiftHint({ carrier }: { carrier: string }) {
  const file = useFile("national_rankings.json");
  if (!file.data) return <Status file={file} name="national_rankings.json" what="2026 changes" />;
  const rows = file.data.metadata.matched.inter_island.carriers;
  return (
    <aside className="shift">
      <h3>2025 baseline pattern</h3>
      <p>The airline factor learned only from 2025. Two airlines have since moved against their rivals on shared routes:</p>
      <table className="plain">
        <thead><tr><th scope="col">Airline</th><th scope="col">Jan–Oct 2025</th><th scope="col">Jan–Oct 2026</th></tr></thead>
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
      <p className="note">Points more often late than rivals, without flights between Hawaiian islands.</p>
    </aside>
  );
}

const FACTOR_NAMES: Record<string, string> = {
  carrier: "Airline", origin_airport_id: "Leaving from", dest_airport_id: "Going to",
  month: "Month", day_of_week: "Weekday", departure_hour: "Hour", distance: "Distance",
};

function Estimator({ model, airports, hub, route, dest, url, go }: { model: ModelFile } & ViewProps) {
  const destinations = useMemo(() => (route ? [...records(route.destinations)].sort((a, b) => b.n - a.n) : []), [route]);
  const carrier = url.carrier ?? (route && dest ? busiestCarrier(route, dest.dest_id) : null) ?? "UA";
  const month = url.month ?? 7;
  const weekday = url.weekday ?? 5;
  const hour = url.hour ?? (url.window ? windowInfo(url.window).representativeHour : 18);
  const trip = hub && dest && {
    carrier, originId: hub.airport_id, destId: dest.dest_id, month, weekday, hour, distance: dest.distance,
  };
  const late = trip && scoreTrip(model.risk_breakdown, "is_delay_15", trip);
  const severe = trip && scoreTrip(model.risk_breakdown, "is_severe_3hr_or_cancel", trip);
  const flown = route && dest && records(route.carriers).some((row) => row.dest_id === dest.dest_id && row.carrier === carrier);
  const value = (factor: Factor) =>
    ({
      carrier: CARRIERS[carrier], origin_airport_id: hub?.iata, dest_airport_id: dest?.iata, month: MONTHS[month - 1],
      day_of_week: WEEKDAYS[weekday - 1], departure_hour: hourLabel(hour), distance: `${count(dest?.distance)} miles`,
    })[factor.feature];
  const largest = late ? Math.max(0.5, ...late.factors.map((factor) => Math.abs(factor.logOdds))) : 1;
  return (
    <>
      <div className="fields">
        <Picker label="From" value={hub?.iata ?? null} placeholder="Choose an airport" onChange={(iata) => go({ origin: iata, dest: null })}
          options={airports.airports.map((item) => ({ value: item.iata, code: item.iata, label: item.municipality }))} />
        <Picker label="To" value={dest?.iata ?? null} placeholder={hub ? "Choose a destination" : "Choose From first"} onChange={(iata) => go({ dest: iata })}
          options={destinations.map((item) => ({ value: item.iata, code: item.iata, label: item.municipality }))} />
        <Picker label="Airline" value={carrier} onChange={(code) => go({ carrier: code })}
          options={Object.entries(CARRIERS).map(([code, name]) => ({ value: code, code, label: name }))} />
        <Picker label="Month" value={String(month)} onChange={(text) => go({ month: Number(text) })}
          options={MONTHS.map((name, i) => ({ value: String(i + 1), label: name }))} />
        <Picker label="Weekday" value={String(weekday)} onChange={(text) => go({ weekday: Number(text) })}
          options={WEEKDAYS.map((name, i) => ({ value: String(i + 1), label: name }))} />
        <Picker label="Scheduled departure" value={String(hour)} onChange={(text) => go({ hour: Number(text), window: windowForHour(Number(text)) })}
          options={Array.from({ length: 24 }, (_, i) => ({ value: String(i), label: hourLabel(i) }))} />
      </div>
      {!trip || !late || !severe ? (
        <div className="status">
          <p>Choose where you are flying from and to.</p>
          <button type="button" className="quiet" onClick={() => go({ origin: "ORD", dest: "AUS" })}>Try Chicago to Austin</button>
        </div>
      ) : (
        <div className="estimate">
          <div>
            <dl className="readouts" data-estimate>
              <div><dt>15+ min late</dt><dd><Flap text={percent(late.probability)} /></dd></div>
              <div><dt>3+ hours late or canceled</dt><dd><Flap text={percent(severe.probability)} /></dd></div>
            </dl>
            <p className="note">
              {url.window && url.hour === windowInfo(url.window).representativeHour && <>{hourLabel(hour)} stands in for {windowInfo(url.window).hours}. </>}
              {!flown && <>{CARRIERS[carrier]} does not fly this route in our data, so this mixes separate patterns. </>}
              {late.factors.some((factor) => !factor.listed) && <>2025 had no flights for one of these choices, so it counts as average (0.0). </>}
              A guess from past patterns. It knows nothing about the weather or air traffic on the day.
            </p>
            <ShiftHint carrier={carrier} />
          </div>
          <div className="factors">
            <h3>What moves the 15+ minute estimate</h3>
            <p className="factor-axis" aria-hidden="true"><span>Lowers the odds</span><span>Raises the odds</span></p>
            <ul>
              {late.factors.map((factor) => {
                const share = (Math.abs(factor.logOdds) / largest) * 50;
                return (
                  <li key={factor.feature}>
                    <span>
                      {FACTOR_NAMES[factor.feature]} <b>{value(factor)}</b>
                      {factor.feature === "carrier" && <em>2025 baseline pattern</em>}
                    </span>
                    <span className="gap-track" aria-hidden="true">
                      <i className={factor.logOdds > 0 ? "worse" : "better"} style={{ left: `${factor.logOdds > 0 ? 50 : 50 - share}%`, width: `${share}%` }} />
                    </span>
                    <span className="mono">×{Math.exp(factor.logOdds).toFixed(2)}</span>
                  </li>
                );
              })}
            </ul>
            <p className="note">Odds compared with the average 2025 flight. These are associations, not causes.</p>
          </div>
        </div>
      )}
    </>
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
      <div className="blame">
        {rows.map((row) => (
          <div key={`${row.target}-${row.name}`} className="blame-row">
            <span>{row.label}<small>{row.name === "logistic" ? "Logistic" : "Boosted"} model</small></span>
            <span className="blame-bar" aria-hidden="true">
              <i className="sure" style={{ width: `${row.range[0] * 100}%` }} />
              <i className="maybe" style={{ width: `${(row.range[1] - row.range[0]) * 100}%` }} />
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
      lineStyle: { color: solid ? CHART_TEXT.ink : CHART_TEXT.muted, width: 2, type: solid ? "solid" : "dashed" },
      itemStyle: { color: solid ? CHART_TEXT.ink : CHART_TEXT.ground, borderColor: solid ? CHART_TEXT.ink : CHART_TEXT.muted, borderWidth: 2 },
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
    return row ? [{ ...item, row }] : [];
  });
  const most = Math.max(...drift.flatMap(({ row }) => [row.observed_rate, row.mean_predicted_rate])) * 1.1;
  return (
    <>
      <div className="controls">
        <Segmented label="Outcome" options={TARGETS} value={target} onChange={setTarget} />
        <ul className="legend">
          <li><i className="mark now" aria-hidden="true" />Boosted</li>
          <li><i className="mark was" aria-hidden="true" />Logistic</li>
        </ul>
      </div>
      <div className="split">
        <div>
          <Canvas
            option={option}
            height={400}
            label={`Calibration on January to October 2026: predicted against actual rates in 10 groups for two models. ${rows.filter((row) => row.model === "boosted").map((row) => `${percent(row.mean_predicted_rate)} predicted, ${percent(row.observed_rate)} happened`).join("; ")}.`}
          />
          <p className="note">Flights of January to October 2026, in 10 equal groups from lowest to highest predicted risk. On the thin diagonal, predictions match reality.</p>
        </div>
        <div className="finding">
          <h3>Where 2026 broke the 2025 pattern</h3>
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
          <p className="note">Boosted model. The open dot is the prediction and the filled dot is what happened.</p>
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
