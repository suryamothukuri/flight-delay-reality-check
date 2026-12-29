import { scaleLinear } from "@visx/scale";
import { useState } from "react";
import type { ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { PaddingCarrier, PaddingChange, PaddingRoute } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, minutes, signedMinutes } from "../lib/format";
import { DataTable } from "../ui/DataTable";
import { Segmented } from "../ui/Segmented";
import { Status } from "../ui/Status";
import "./schedule.css";
import { looksOff, minuteRange, paddingAnswer, spanFrom, yearToYear, type Span } from "./scheduleData";

/** The largest schedule increases among busy routes, found in the Phase 1 audit. */
const NOTABLE = ["HPN-ORD", "OKC-ORD", "GSP-CLT", "PHL-DFW", "PIT-PHL"];

interface Row {
  key: string;
  code: string;
  name: string;
  n: number;
  /** Average minutes over all flights, whichever comparison is drawn. */
  raw: PaddingChange;
  sched: Span | null;
  actual: Span | null;
  /** The airline's 2026 flights stop before October. */
  partial: boolean;
  open: { label: string; go(): void };
}

export default function ScheduleView({ airports, hub, dest, go, open }: ViewProps) {
  const file = useFile("padding_trends.json");
  const [subject, setSubject] = useState<"routes" | "airlines">("routes");
  const [basis, setBasis] = useState<"raw" | "matched">("raw");
  /** The row whose averages show. `held` means it was tapped or clicked, so it stays open. */
  const [active, setActive] = useState<{ key: string; held: boolean } | null>(null);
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
  // Raw: minutes from the 2025 schedule, so padding shows as the space between the two lines.
  // Matched: only changes exist, so each line starts at its own 2025 level.
  const lines = (row: PaddingRoute | PaddingCarrier, schedChange: number | null, actualChange: number | null) =>
    matched
      ? { sched: spanFrom(0, schedChange), actual: spanFrom(0, actualChange) }
      : { sched: spanFrom(0, row.sched_change), actual: spanFrom(row.actual_2025 - row.sched_2025, row.actual_change) };
  const rows: Row[] =
    subject === "routes"
      ? chosen.map((row) => ({
          key: code(row), code: code(row).replace("-", "–"),
          name: `${labels.get(row.origin_id)?.municipality} to ${labels.get(row.dest_id)?.municipality}`,
          n: row.n_2025 + row.n_2026, raw: row, partial: false,
          ...lines(row, row.same_operator_sched_change, row.same_operator_actual_change),
          open: {
            label: isDest(row) ? "See its best and worst times" : "Open this route",
            go: () => go(isDest(row) ? { view: "timing" } : { origin: labels.get(row.origin_id)!.iata, dest: labels.get(row.dest_id)!.iata }),
          },
        }))
      : [...records(file.data.carriers)].sort(
          (a, b) => ((matched ? b.matched_sched_change : b.sched_change) ?? -99) - ((matched ? a.matched_sched_change : a.sched_change) ?? -99),
        ).map((row) => ({
          key: row.carrier, code: row.carrier, name: CARRIERS[row.carrier]!,
          n: row.n_2025 + row.n_2026, raw: row, partial: row.status === "partial",
          ...lines(row, row.matched_sched_change, row.matched_actual_change),
          open: { label: "Airline details", go: () => open({ kind: "carrier", carrier: row.carrier }) },
        }));
  const x = scaleLinear({ domain: minuteRange(rows.flatMap((row) => [row.sched, row.actual])), range: [0, 100], nice: 6 });
  const ticks = x.ticks(5);
  const change = (span: Span | null) => (span ? span[1] - span[0] : null);
  const lane = (span: Span | null, kind: string) =>
    span && (
      <span className={`lane ${kind}`}>
        <i className="bar" style={{ left: `${x(Math.min(...span))}%`, width: `${Math.abs(x(span[1]) - x(span[0]))}%` }} />
        <i className="was" style={{ left: `${x(span[0])}%` }} />
        <i className="now" style={{ left: `${x(span[1])}%` }} />
      </span>
    );
  const same = subject === "routes" ? "Same airline and month" : "Same route and month";
  const answers = rows.map((row) => ({ name: subject === "routes" ? row.code : row.name, sched: row.sched, actual: row.actual }));
  const mine = subject === "routes" && dest ? answers.find((_, i) => rows[i]!.key === `${hub?.iata}-${dest.iata}`) : undefined;
  const answer = paddingAnswer(answers, subject, matched, mine);
  const absent = subject === "routes" && hub && dest && !chosen.some(isDest);
  const frontier = records(file.data.carriers).find((row) => row.carrier === "F9");
  return (
    <div className="view-body">
      <div className="view-head">
        <h2>
          {subject === "airlines" ? "Did airlines pad their schedules?"
            : mine ? `Did airlines pad ${hub!.municipality} to ${dest!.municipality}?`
              : hub ? `Did airlines pad flights from ${hub.municipality}?` : "Where schedules grew more than flights did"}
        </h2>
        <div className="controls">
          <Segmented label="Subject" options={[{ value: "routes", label: "Routes" }, { value: "airlines", label: "Airlines" }]} value={subject} onChange={setSubject} />
          <Segmented label="Comparison" options={[{ value: "raw", label: "All flights" }, { value: "matched", label: same }]} value={basis} onChange={setBasis} />
        </div>
      </div>
      {answer && <p className="lede answer">{answer}</p>}
      <ul className="legend marks">
        <li><i className="mark sched" aria-hidden="true" />Scheduled time</li>
        <li><i className="mark actual" aria-hidden="true" />Actual time</li>
        <li><i className="mark was" aria-hidden="true" />Jan–Oct 2025</li>
        <li><i className="mark now" aria-hidden="true" />Jan–Oct 2026</li>
      </ul>
      {absent && <p className="note">{hub.iata}–{dest.iata} is not listed: it does not have 1,000 flights with full timing records in both years.</p>}
      {rows.length ? (
        <div className="dumbbells">
          <div className="dumb-row head" aria-hidden="true">
            <span>{subject === "routes" ? "Route" : "Airline"}</span>
            <span className="dumb-axis">
              <b>{matched ? "Minutes of change since 2025" : "Minutes vs. 2025 schedule"}</b>
              <span className="plot">
                {ticks.map((tick) => <span key={tick} className="mono" style={{ left: `${x(tick)}%` }}>{signedMinutes(tick, 0)}</span>)}
              </span>
            </span>
            <span>Scheduled</span>
            <span>Actual</span>
          </div>
          <ul>
            {rows.map((row) => {
              const shown = active?.key === row.key;
              const close = () => setActive((now) => (now?.key === row.key ? null : now));
              const { raw } = row;
              const rounded = looksOff(raw.actual_2025, raw.actual_2026, raw.actual_change) || looksOff(raw.sched_2025, raw.sched_2026, raw.sched_change);
              return (
                <li
                  key={row.key}
                  className={shown ? "shown" : undefined}
                  onPointerEnter={(event) => event.pointerType === "mouse" && setActive((now) => (now?.held ? now : { key: row.key, held: false }))}
                  onPointerLeave={(event) => event.pointerType === "mouse" && !active?.held && close()}
                  onFocus={() => setActive((now) => (now?.key === row.key ? now : { key: row.key, held: false }))}
                  onBlur={(event) => !event.currentTarget.contains(event.relatedTarget) && close()}
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    // The link inside goes away with the detail, so the keyboard returns to its row first.
                    event.currentTarget.querySelector<HTMLElement>("button.dumb-row")!.focus();
                    close();
                  }}
                >
                  <button
                    type="button"
                    className="dumb-row"
                    aria-current={dest && row.key === `${hub?.iata}-${dest.iata}` ? "true" : undefined}
                    aria-expanded={shown}
                    onClick={() => setActive(shown && active.held ? null : { key: row.key, held: true })}
                  >
                    <span><b className="mono">{row.code}</b> <small>{row.name}</small></span>
                    <span className="dumb-track" aria-hidden="true">
                      <span className="plot">
                        {ticks.map((tick) => <i key={tick} className={tick === 0 ? "tick zero" : "tick"} style={{ left: `${x(tick)}%` }} />)}
                        {lane(row.sched, "sched")}
                        {lane(row.actual, "actual")}
                      </span>
                    </span>
                    <span className="mono"><span className="sr-only">scheduled </span>{signedMinutes(change(row.sched))}</span>
                    <span className="mono"><span className="sr-only">actual </span>{signedMinutes(change(row.actual))}</span>
                  </button>
                  {shown && (
                    <div className={active.held ? "dumb-tip card held" : "dumb-tip card"}>
                      <p><b>{row.code}</b> average, 2025 → 2026</p>
                      <dl>
                        <dt>Actual</dt><dd className="mono">{yearToYear(raw.actual_2025, raw.actual_2026, raw.actual_change)}</dd>
                        <dt>Scheduled</dt><dd className="mono">{yearToYear(raw.sched_2025, raw.sched_2026, raw.sched_change)}</dd>
                      </dl>
                      <small>
                        All {count(row.n)} flights, January to October.
                        {row.partial && " Its 2026 flights end early, so the two years are not compared here."}
                        {rounded && " The change is worked out before rounding, so it can be 0.1 off from these averages."}
                        {matched && ` ${same}: actual ${signedMinutes(change(row.actual))}, scheduled ${signedMinutes(change(row.sched))}.`}
                      </small>
                      <button type="button" className="link" onClick={row.open.go}>{row.open.label}</button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ) : (
        <p className="status">No route from {hub?.iata} has 1,000 flights in both years.</p>
      )}
      <p className="note">
        {matched ? "Each line starts at its own 2025 level." : "Left of zero means shorter than the 2025 schedule."}{" "}
        A schedule that grows more than the actual time makes flights look more punctual. Changes come from the unrounded averages, so one can be 0.1 off from the rounded averages shown.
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
        columns={[subject === "routes" ? "Route" : "Airline", "Flights", "Scheduled 2025", "Scheduled 2026", "Actual 2025", "Actual 2026", "Scheduled change", "Actual change"]}
        rows={rows.map((row) => ({
          key: row.key, onSelect: row.open.go,
          cells: [
            `${row.code} ${row.name}`, count(row.n),
            ...[row.raw.sched_2025, row.raw.sched_2026, row.raw.actual_2025, row.raw.actual_2026].map((value) => minutes(value, 1)),
            signedMinutes(change(row.sched)), signedMinutes(change(row.actual)),
          ],
        }))}
      />
    </div>
  );
}
