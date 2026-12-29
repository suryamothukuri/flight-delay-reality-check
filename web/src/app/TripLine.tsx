import type { DataWindow, Destination, Hub, RouteFile } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, percent } from "../lib/format";
import { oneIn, roughly } from "../lib/odds";
import { hourLabel, monthName, monthsOnce, weekdayName, windowInfo } from "../lib/time";
import { Figure } from "../ui/Figure";
import { observedFor } from "./trip";
import type { UrlState } from "./urlState";
import { useTripScore } from "./useTripScore";

interface Props {
  route: RouteFile;
  hub: Hub;
  dest: Destination | null;
  url: UrlState;
  /** The months the data covers. */
  span: DataWindow;
  go(change: Partial<UrlState>): void;
}

/** Whether the search named a month, a weekday or a time of day. */
export const isDated = (url: UrlState) => url.month !== null || url.weekday !== null || url.window !== null;

/**
 * What the record says about the month, weekday and time searched for. The month and the weekday
 * are separate records, and the model estimate is a third number: they are never multiplied.
 */
export function TripLine({ route, hub, dest, url, span, go }: Props) {
  const score = useTripScore(route, hub, dest, url);
  if (!isDated(url)) return null;
  const observed = observedFor(route, dest?.dest_id ?? null, url);
  // One record reads as "Your Wednesday". Several stand side by side, each with its own name.
  const single = observed.length === 1;
  const when = [
    url.month !== null && monthName(url.month),
    url.weekday !== null && weekdayName(url.weekday),
    url.window !== null && windowInfo(url.window).hours,
  ].filter(Boolean).join(", ");
  const only = url.month === null ? undefined : monthsOnce(span).get(url.month);
  return (
    <section className={single ? "trip" : "trip wide"} aria-label="Your trip">
      <h2>{single ? `Your ${when}` : "Your trip"}</h2>
      {!single && <Clear go={go} />}
      {only && <p className="once">Only one {monthName(url.month!)} is in this data ({only}).</p>}
      <ul>
        {observed.map((row) => (
          <li key={row.label}>
            {!single && `${row.label} `}
            {row.completed ? (
              <>
                <Figure text={percent(row.late / row.completed)} />{" "}
                <small>15+ min late, of {count(row.completed)} flights{url.carrier && ", all airlines"}{row.completed < 30 && ", too few to trust"}</small>
              </>
            ) : <small>No flights on record</small>}
          </li>
        ))}
        {score && (
          <li data-trip="model">
            Model estimate <Figure text={oneIn(score.probability).replace("about ", "")} />{" "}
            <small>
              {roughly(score.probability)}, for {score.carrier ? CARRIERS[score.carrier] : "an average airline"}{" "}
              <span className="keep">
                <small>at {hourLabel(score.hour)}</small>{" "}
                <button type="button" className="link" onClick={() => go({ view: "risk" })}>See why</button>
              </span>
            </small>
          </li>
        )}
      </ul>
      {single && <Clear go={go} />}
    </section>
  );
}

function Clear({ go }: Pick<Props, "go">) {
  return <button type="button" className="link" onClick={() => go({ month: null, weekday: null, window: null, hour: null })}>Clear dates</button>;
}
