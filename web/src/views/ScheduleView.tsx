import { scaleLinear } from "@visx/scale";
import { useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { PaddingCarrier, PaddingRoute } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, minutes, signedMinutes } from "../lib/format";
import { DataTable } from "../ui/DataTable";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";

/** The largest schedule increases among busy routes, found in the Phase 1 audit. */
const NOTABLE = ["HPN-ORD", "OKC-ORD", "GSP-CLT", "PHL-DFW", "PIT-PHL"];

interface Row {
  key: string;
  code: string;
  name: string;
  n: number;
  /** Minutes: 2025 and 2026 positions of the schedule and the actual time. */
  sched: [number, number] | null;
  actual: [number, number] | null;
  detail: string;
  onSelect(): void;
}

export default function ScheduleView({ airports, hub, dest, go, open }: ViewProps) {
  const file = useFile("padding_trends.json");
  const [subject, setSubject] = useState<"routes" | "airlines">("routes");
  const [basis, setBasis] = useState<"raw" | "matched">("raw");
  if (file.status !== "ready") return <Status file={file} name="padding_trends.json" what="Schedule changes" />;
  const labels = new Map(records(airports.airport_labels).map((row) => [row.airport_id, row]));
  const code = (row: PaddingRoute) => `${labels.get(row.origin_id)?.iata}-${labels.get(row.dest_id)?.iata}`;
  const routes = records(file.data.routes);
  const isDest = (row: PaddingRoute) => row.origin_id === hub?.airport_id && row.dest_id === dest?.dest_id;
  const chosen = hub
    ? routes.filter((row) => row.origin_id === hub.airport_id)
        .sort((a, b) => Number(isDest(b)) - Number(isDest(a)) || Math.abs(b.sched_change ?? 0) - Math.abs(a.sched_change ?? 0)).slice(0, 10)
    : NOTABLE.flatMap((name) => routes.find((row) => code(row) === name) ?? []);
  const matched = basis === "matched";
  const from = (start: number, change: number | null): [number, number] | null => (change === null ? null : [start, start + change]);
  // Raw: minutes from the 2025 schedule, so padding shows as the space between the two lines.
  // Matched: only changes exist, so each line starts at its own 2025 level.
  const lines = (row: PaddingRoute | PaddingCarrier, schedChange: number | null, actualChange: number | null) =>
    matched
      ? { sched: from(0, schedChange), actual: from(0, actualChange) }
      : { sched: from(0, row.sched_change), actual: from(row.actual_2025 - row.sched_2025, row.actual_change) };
  const rows: Row[] =
    subject === "routes"
      ? chosen.map((row) => ({
          key: code(row), code: code(row).replace("-", "–"),
          name: `${labels.get(row.origin_id)?.municipality} to ${labels.get(row.dest_id)?.municipality}`,
          n: row.n_2025 + row.n_2026,
          ...lines(row, row.same_operator_sched_change, row.same_operator_actual_change),
          detail: `${minutes(row.sched_2025)} to ${minutes(row.sched_2026)} min`,
          onSelect: () => go({ origin: labels.get(row.origin_id)!.iata, dest: labels.get(row.dest_id)!.iata }),
        }))
      : [...records(file.data.carriers)].sort(
          (a, b) => ((matched ? b.matched_sched_change : b.sched_change) ?? -99) - ((matched ? a.matched_sched_change : a.sched_change) ?? -99),
        ).map((row) => ({
          key: row.carrier, code: row.carrier, name: CARRIERS[row.carrier]!,
          n: row.n_2025 + row.n_2026,
          ...lines(row, row.matched_sched_change, row.matched_actual_change),
          detail: `${minutes(row.sched_2025)} to ${minutes(row.sched_2026)} min`,
          onSelect: () => open({ kind: "carrier", carrier: row.carrier }),
        }));
  const every = rows.flatMap((row) => [...(row.sched ?? []), ...(row.actual ?? []), 0]);
  const x = scaleLinear({ domain: [Math.min(...every) - 1, Math.max(...every) + 1], range: [0, 100], nice: true });
  const change = (pair: [number, number] | null) => (pair ? pair[1] - pair[0] : null);
  const lane = (pair: [number, number] | null, kind: string) =>
    pair && (
      <span className={`lane ${kind}`}>
        <i className="bar" style={{ left: `${x(Math.min(...pair))}%`, width: `${Math.abs(x(pair[1]) - x(pair[0]))}%` }} />
        <i className="was" style={{ left: `${x(pair[0])}%` }} />
        <i className="now" style={{ left: `${x(pair[1])}%` }} />
      </span>
    );
  const frontier = records(file.data.carriers).find((row) => row.carrier === "F9");
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>{subject === "airlines" ? "Did airlines pad their schedules?" : hub ? `Schedule changes from ${hub.iata}` : "Where schedules grew more than flights did"}</h2>
        <Segmented label="Subject" options={[{ value: "routes", label: "Routes" }, { value: "airlines", label: "Airlines" }]} value={subject} onChange={setSubject} />
      </div>
      <div className="controls">
        <Segmented
          label="Comparison"
          options={[{ value: "raw", label: "All flights" }, { value: "matched", label: subject === "routes" ? "Same airline and month" : "Same route and month" }]}
          value={basis}
          onChange={setBasis}
        />
        <ul className="legend">
          <li><i className="mark was" aria-hidden="true" />Jan–Oct 2025</li>
          <li><i className="mark now" aria-hidden="true" />Jan–Oct 2026</li>
          <li><i className="mark sched" aria-hidden="true" />Scheduled</li>
          <li><i className="mark actual" aria-hidden="true" />Actual</li>
        </ul>
      </div>
      {rows.length ? (
        <div className={subject === "airlines" ? "dumbbells airlines" : "dumbbells"}>
          <div className="dumb-row head" aria-hidden="true">
            <span>{subject === "routes" ? "Route" : "Airline"}</span>
            <span className="dumb-axis">
              {x.ticks(5).map((tick) => <span key={tick} className="mono" style={{ left: `${x(tick)}%` }}>{signedMinutes(tick, 0)}</span>)}
            </span>
            <span>Scheduled</span>
            <span>Actual</span>
          </div>
          {rows.map((row) => (
            <button key={row.key} type="button" className="dumb-row" onClick={row.onSelect} aria-current={dest && row.key === `${hub?.iata}-${dest.iata}` ? "true" : undefined}>
              <span><b className="mono">{row.code}</b> <small>{row.name}</small></span>
              <span className="dumb-track">
                {x.ticks(5).map((tick) => <i key={tick} className={tick === 0 ? "tick zero" : "tick"} style={{ left: `${x(tick)}%` }} />)}
                {lane(row.sched, "sched")}
                {lane(row.actual, "actual")}
              </span>
              <span className="mono">{signedMinutes(change(row.sched))}</span>
              <span className="mono">{signedMinutes(change(row.actual))}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="status">No route from {hub?.iata} has 1,000 flights in both years.</p>
      )}
      <p className="note">
        {matched ? "Minutes of change since 2025. Each line starts at its own 2025 level." : "Minutes compared with the 2025 schedule. Left of zero means shorter than that schedule."}{" "}
        A schedule that grows more than the actual time makes flights look more punctual.
        {hub && subject === "routes" && " Showing the largest changes among routes with 1,000 flights in both years."}
      </p>
      {subject === "airlines" && frontier && (
        <p className="readline">
          Frontier's schedules look <b className="mono">{minutes(Math.abs(frontier.sched_change ?? 0), 1)}</b> minutes shorter over all flights, but{" "}
          <b className="mono">{minutes(frontier.matched_sched_change, 1)}</b> minutes longer on the same routes and months. It shifted
          toward shorter routes. Spirit stopped flying in May 2026, so only its matched change is shown.
        </p>
      )}
      <DataTable
        caption="Change in scheduled and actual minutes, January to October 2025 to 2026"
        columns={[subject === "routes" ? "Route" : "Airline", "Flights", "Scheduled time, all flights", "Scheduled change", "Actual change"]}
        rows={rows.map((row) => ({ key: row.key, cells: [`${row.code} ${row.name}`, count(row.n), row.detail, signedMinutes(change(row.sched)), signedMinutes(change(row.actual))], onSelect: row.onSelect }))}
      />
    </div>
  );
}
