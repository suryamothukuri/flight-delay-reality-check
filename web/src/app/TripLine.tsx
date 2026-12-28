import { useFile } from "../exports/store";
import type { Destination, Hub, RouteFile } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, percent } from "../lib/format";
import { hourLabel, monthName, weekdayName, windowInfo } from "../lib/time";
import { scoreTrip } from "../model/risk";
import { busiestCarrier, observedFor } from "./trip";
import type { UrlState } from "./urlState";

interface Props {
  route: RouteFile;
  hub: Hub;
  dest: Destination | null;
  url: UrlState;
  go(change: Partial<UrlState>): void;
}

/**
 * What the record says about the month, weekday and time searched for. The month and the weekday
 * are separate records, and the model estimate is a third number: they are never multiplied.
 */
export function TripLine({ route, hub, dest, url, go }: Props) {
  const asked = url.month !== null || url.weekday !== null || url.window !== null;
  const complete = dest && url.month !== null && url.weekday !== null && url.window !== null;
  const model = useFile(complete ? "model_eval.json" : null);
  if (!asked) return null;
  const hour = url.hour ?? (url.window && windowInfo(url.window).representativeHour);
  const carrier = url.carrier ?? (dest && busiestCarrier(route, dest.dest_id));
  const score =
    complete && model.data && hour !== null && carrier
      ? scoreTrip(model.data.risk_breakdown, "is_delay_15", {
          carrier, originId: hub.airport_id, destId: dest.dest_id, month: url.month!, weekday: url.weekday!, hour, distance: dest.distance,
        })
      : null;
  const at = score && `${weekdayName(url.weekday!)} at ${hourLabel(hour!)}`;
  const standIn = url.window && url.hour === windowInfo(url.window).representativeHour ? `standing in for ${windowInfo(url.window).hours}` : null;
  return (
    <section className="trip" aria-label="Your trip">
      <h2>Your trip</h2>
      <ul>
        {observedFor(route, dest?.dest_id ?? null, url).map((row) => (
          <li key={row.label}>
            {row.label}{" "}
            {row.completed ? (
              <>
                <b className="mono">{percent(row.late / row.completed)}</b> late <small>of {count(row.completed)} flights{row.completed < 30 && ", too few to trust"}</small>
              </>
            ) : <small>no flights on record</small>}
          </li>
        ))}
        {score && (
          <li data-trip="model">
            Model estimate <b className="mono">{percent(score.probability)}</b>{" "}
            <small>
              {CARRIERS[carrier!]}{url.carrier ? "" : " (busiest here)"}, {monthName(url.month!)}, {standIn && `${at}, `}
            </small>
            <span className="keep">
              <small>{standIn ?? at}</small>{" "}
              <button type="button" className="link" onClick={() => go({ view: "risk" })}>See why</button>
            </span>
          </li>
        )}
      </ul>
      <button type="button" className="link" onClick={() => go({ month: null, weekday: null, window: null, hour: null })}>Clear dates</button>
    </section>
  );
}
