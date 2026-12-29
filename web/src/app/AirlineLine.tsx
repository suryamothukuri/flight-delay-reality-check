import { useFile } from "../exports/store";
import { records } from "../exports/table";
import type { Destination, Hub, RouteFile } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, percent } from "../lib/format";
import { lateRate, sumCounts } from "../lib/rates";
import { Figure } from "../ui/Figure";
import { longDate } from "../views/rankingData";

interface Props {
  carrier: string;
  hub: Hub | null;
  route: RouteFile | null;
  dest: Destination | null;
  /** The search named a destination this airport has no nonstop flights to, so everything here is about the airport. */
  noService: boolean;
}

/** The airline that was searched for: its record here, or a notice that it does not fly here, then its nationwide gap. */
export function AirlineLine({ carrier, hub, route, dest, noService }: Props) {
  const file = useFile("national_rankings.json");
  const name = CARRIERS[carrier]!;
  const place = hub && (dest ? `${hub.iata}–${dest.iata}` : hub.iata);
  const overall = file.data && records(file.data.marketing.overall).find((row) => row.carrier === carrier);
  const matched = file.data && records(file.data.marketing.matched).find((row) => row.carrier === carrier);

  const here = route && records(route.carriers).filter((row) => !dest || row.dest_id === dest.dest_id);
  const own = here ? sumCounts(here.filter((row) => row.carrier === carrier)) : null;
  const all = here && sumCounts(here);
  const missing = own?.n === 0;

  const gap = matched?.matched_gap ?? 0;
  const size = Math.abs(gap * 100).toFixed(1);
  const rate = own && lateRate(own);
  return (
    <section className={missing ? "airline-line missing" : "airline-line"} aria-label="The airline you searched for">
      {missing ? (
        <p role="status">
          <b>{name} does not fly {dest ? `${place} nonstop` : `from ${place}`} in this data.</b> The numbers below cover all airlines{noService && ` from ${place}`}.
        </p>
      ) : own && all && own.n === all.n ? (
        <p><b>{name} is the only airline {dest ? "on" : "at"} {place}</b>, so the numbers below are its own.</p>
      ) : own && own.completed_n < 30 ? (
        <p><b>{name} {dest ? "on" : "from"} {place}:</b> only {count(own.completed_n)} completed {own.completed_n === 1 ? "flight" : "flights"}, too few to give a rate.</p>
      ) : own ? (
        <p><b>{name} {dest ? "on" : "from"} {place}:</b> <Figure text={percent(rate)} /> land 15+ minutes late, of {count(own.completed_n)} completed flights.</p>
      ) : overall && (
        <p><b>{name} nationwide:</b> <Figure text={percent(overall.delay_15_rate)} /> land 15+ minutes late, of {count(overall.completed_n)} completed flights.</p>
      )}
      {matched && overall && (
        <p className="note">
          <b>{hub ? "Nationwide, not just here:" : "Fair comparison:"}</b>{" "}
          {matched.low_coverage
            ? `${name} shares too few flights with rivals to compare.`
            : Number(size) === 0
              ? `${name} is late as often as its rivals on the same routes, months and times.`
              : `${name} is late ${gap < 0 ? "less" : "more"} often than its rivals on the same routes, months and times, by ${size} points.`}
          {overall.partial_window && ` Its flights ended ${longDate(overall.last_flight_date)}.`}
        </p>
      )}
    </section>
  );
}
