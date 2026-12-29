import type { Detail, ViewProps } from "../app/types";
import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { CarrierTotals, Counts, MonthPoint, Percentiles, RouteMonth } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, minutes, percent } from "../lib/format";
import { cancelRate, lateRate, sumCounts, threeHourLateCount, threeHourLateRate } from "../lib/rates";
import { RefundNote } from "./RefundNote";
import { Sheet } from "./Sheet";
import { Sparkline } from "./Sparkline";
import { Status } from "./Status";
import { groupBy } from "../lib/groupBy";
import { basisOf } from "../views/timingData";

type Props = Pick<ViewProps, "airports" | "hub" | "route" | "dest"> & { detail: Detail; onClose(): void };

function CountFacts({ counts }: { counts: Counts }) {
  return (
    <>
      <dl className="facts">
        <div>
          <dt>Completed flights</dt>
          <dd>
            <b className="mono">{count(counts.completed_n)}</b>
            <small>of {count(counts.n)} scheduled</small>
            <small>{count(counts.cancelled_n)} canceled, {count(counts.diverted_n)} diverted</small>
          </dd>
        </div>
        <div><dt>15+ minutes late</dt><dd><b className="mono">{percent(lateRate(counts))}</b><small>{count(counts.delayed_15_n)} of {count(counts.completed_n)} completed</small></dd></div>
        <div><dt>3+ hours late</dt><dd><b className="mono">{percent(threeHourLateRate(counts))}</b><small>{count(threeHourLateCount(counts))} of {count(counts.completed_n)} completed</small></dd></div>
        <div><dt>Canceled</dt><dd><b className="mono">{percent(cancelRate(counts))}</b><small>{count(counts.cancelled_n)} of {count(counts.n)} scheduled</small></dd></div>
      </dl>
      <h3>Diverted</h3>
      <p>
        <b className="mono">{count(counts.diverted_n)}</b> {counts.diverted_n === 1 ? "flight" : "flights"} landed
        somewhere else first. <b className="mono">{count(counts.diverted_3hr_n)}</b> reached the destination 3+ hours
        late and <b className="mono">{count(counts.diverted_unreached_n)}</b> never did. None of them are in the late
        rates above.
      </p>
    </>
  );
}

function PercentileFacts({ row }: { row: Percentiles }) {
  const say = (value: number | null) =>
    value === null ? "n/a" : <><b className="mono">{minutes(Math.abs(value))}</b> min {value < 0 ? "early" : "late"}</>;
  return (
    <dl className="facts">
      <div><dt>Typical (half arrive sooner)</dt><dd>{say(row.arr_delay_p50)}</dd></div>
      <div><dt>9 in 10 flights within</dt><dd>{say(row.arr_delay_p90)}</dd></div>
      <div><dt>19 in 20 flights within</dt><dd>{say(row.arr_delay_p95)}</dd></div>
    </dl>
  );
}

/** Adds airlines together month by month. */
function monthly(rows: RouteMonth[]): MonthPoint[] {
  const months = groupBy(rows, (row) => row.year_month);
  return [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([year_month, group]) => {
    const total = sumCounts(group);
    return {
      year_month, n: total.n, low_sample: total.n < 30,
      delay_15_rate: lateRate(total), cancel_rate: cancelRate(total), severe_3hr_cancel_rate: null,
    };
  });
}

function NationalCarrier({ carrier }: { carrier: string }) {
  const file = useFile("national_rankings.json");
  if (file.status !== "ready") return <Status file={file} name="national_rankings.json" what="Airline details" />;
  const { overall, monthly: months, monthly_combined: combined } = file.data.marketing;
  const row = records(overall).find((item) => item.carrier === carrier);
  if (!row) return <p>No national record for this airline.</p>;
  const own = records(file.data.operating.overall).find((item) => item.carrier === carrier)?.n ?? 0;
  const trend = records(carrier === "AS+HA" ? combined : months).filter((item) => item.carrier === carrier);
  return (
    <>
      <CountFacts counts={row} />
      <h3>Arrival delay</h3>
      <PercentileFacts row={row} />
      <h3>Late rate by month</h3>
      <Sparkline points={trend} />
      {row.partial_window && <p className="note">Spirit stopped flying after May 1, 2026, so its last months are missing, not on time.</p>}
      <h3>Who operates the flights</h3>
      {own >= row.n ? (
        <p>{CARRIERS[carrier]} flies all of these itself.</p>
      ) : (
        <p>
          {CARRIERS[carrier]} flies <b className="mono">{percent(own / row.n)}</b> of its {count(row.n)} scheduled flights itself. Regional airlines fly the
          rest under its brand. Pick a route to see which ones.
        </p>
      )}
    </>
  );
}

function LocalCarrier({ carrier, airports, route, dest }: { carrier: string } & Pick<Props, "airports" | "route" | "dest">) {
  if (!route) return null;
  const mine = (row: { dest_id: number; carrier: string }) =>
    row.carrier === carrier && (!dest || row.dest_id === dest.dest_id);
  const rows = records(route.carriers).filter(mine);
  if (!rows.length) return <p>{CARRIERS[carrier]} had no flights here between January 2025 and October 2026.</p>;
  const operators = [...groupBy(records(route.operating_carriers).filter(mine), (row) => row.operating_carrier)]
    .map(([code, group]) => ({ code, n: group.reduce((sum, row) => sum + row.completed_n, 0), rate: dest ? group[0]!.delay_15_rate : null }))
    .sort((a, b) => b.n - a.n);
  return (
    <>
      <CountFacts counts={sumCounts(rows)} />
      <h3>Arrival delay</h3>
      {dest ? <PercentileFacts row={rows[0]!} /> : <p className="note">Typical delays cannot be added up across routes. Pick a destination to see them.</p>}
      <h3>Late rate by month</h3>
      <Sparkline points={monthly(records(route.months).filter(mine))} />
      <h3>Who operates the flights</h3>
      <table className="plain">
        <thead><tr><th scope="col">Operated by</th><th scope="col">Completed flights</th>{dest && <th scope="col">15+ min late</th>}</tr></thead>
        <tbody>
          {operators.map((row) => (
            <tr key={row.code}>
              <th scope="row"><b className="mono">{row.code}</b> {airports.metadata.carrier_names[row.code]}</th>
              <td>{count(row.n)}</td>
              {dest && <td>{percent(row.rate)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function RouteDetail({ route, dest }: Pick<Props, "route" | "dest">) {
  if (!route) return null;
  const here = (row: { dest_id: number }) => !dest || row.dest_id === dest.dest_id;
  const rows: CarrierTotals[] = records(route.carriers).filter(here).sort((a, b) => b.n - a.n);
  return (
    <>
      <CountFacts counts={sumCounts(rows)} />
      <h3>Late rate by month</h3>
      <Sparkline points={monthly(records(route.months).filter(here))} />
      {dest && (
        <>
          <h3>Arrival delay by airline, in minutes</h3>
          <table className="plain delays">
            <thead><tr><th scope="col">Airline</th><th scope="col">Completed flights</th><th scope="col">Typical</th><th scope="col">9 in 10 within</th><th scope="col">19 in 20 within</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.carrier} className={row.low_sample ? "low" : undefined}>
                  <th scope="row"><b className="mono">{row.carrier}</b> {CARRIERS[row.carrier]}</th>
                  <td>{count(row.completed_n)}</td>
                  <td>{minutes(row.arr_delay_p50)}</td>
                  <td>{minutes(row.arr_delay_p90)}</td>
                  <td>{minutes(row.arr_delay_p95)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">Half of flights arrive sooner than the typical one, and 9 in 10 within the minutes shown. Negative minutes are early.</p>
        </>
      )}
    </>
  );
}

export function DetailDrawer({ detail, onClose, ...scope }: Props) {
  const { hub, dest } = scope;
  const place = hub ? (dest ? `${hub.iata}–${dest.iata}` : `all departures from ${hub.iata}`) : "all domestic flights";
  if (detail.kind === "carrier") {
    return (
      <Sheet title={CARRIERS[detail.carrier] ?? detail.carrier} onClose={onClose}>
        <p className="scope">{hub ? place : "All domestic flights"}, January 2025 to October 2026</p>
        {hub ? <LocalCarrier carrier={detail.carrier} {...scope} /> : <NationalCarrier carrier={detail.carrier} />}
        <RefundNote />
      </Sheet>
    );
  }
  if (detail.kind === "route") {
    return (
      <Sheet title={hub && dest ? `${hub.municipality} to ${dest.municipality}` : `Departures from ${hub?.municipality}`} onClose={onClose}>
        <p className="scope">{place}, January 2025 to October 2026</p>
        <RouteDetail {...scope} />
        <RefundNote />
      </Sheet>
    );
  }
  const { cell } = detail;
  return (
    <Sheet title={detail.title} onClose={onClose}>
      <p className="scope">{place}, all 22 months together</p>
      {cell.low_sample && <p className="note">Only {count(cell.n)} scheduled flights, so these rates are mostly noise.</p>}
      <dl className="facts">
        <div><dt>Completed flights</dt><dd><b className="mono">{count(cell.completed_n)}</b><small>of {count(cell.n)} scheduled</small></dd></div>
        <div><dt>15+ minutes late</dt><dd><b className="mono">{percent(cell.delay_15_rate)}</b><small>{count(cell.delayed_15_n)} of {count(cell.completed_n)} completed</small></dd></div>
        <div><dt>3+ hours late or canceled</dt><dd><b className="mono">{percent(cell.severe_3hr_cancel_rate)}</b><small>of {count(basisOf(cell, "severe_3hr_cancel_rate").n)} {basisOf(cell, "severe_3hr_cancel_rate").of}</small></dd></div>
        <div><dt>Canceled</dt><dd><b className="mono">{percent(cell.cancel_rate)}</b><small>of {count(cell.n)} scheduled</small></dd></div>
      </dl>
      <RefundNote />
    </Sheet>
  );
}
