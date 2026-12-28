import type { CauseShares, Counts, DataWindow } from "../exports/types";
import { CARRIERS } from "../lib/carriers";
import { count, inWords, percent } from "../lib/format";
import { cancelRate, CAUSES, lateRate, threeHourLateCount, threeHourLateRate, type CauseKey } from "../lib/rates";
import { hourLabel, monthName, shortMonth, weekdayName } from "../lib/time";
import type { Observed } from "./trip";
import type { TripScore } from "./useTripScore";

const FEW = 30;
const FRACTIONS = [[1, 8], [1, 7], [1, 6], [1, 5], [1, 4], [3, 10], [1, 3], [2, 5], [1, 2], [3, 5], [2, 3], [3, 4], [4, 5], [9, 10]] as const;
const ONE_IN = [8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000];

/** The nearest easy fraction: 0.163 to "about 1 in 6", 0.016 to "about 1 in 60". */
export function oneIn(rate: number): string {
  if (rate <= 0) return "none";
  if (rate >= 0.95) return "nearly all";
  const nearest = <T,>(options: readonly T[], value: (option: T) => number) =>
    options.reduce((best, option) => (Math.abs(Math.log(value(option) / rate)) < Math.abs(Math.log(value(best) / rate)) ? option : best));
  if (rate < 1 / 1000) return "fewer than 1 in 1,000";
  if (rate < 0.118) return `about 1 in ${count(nearest(ONE_IN, (n) => 1 / n))}`;
  const [part, whole] = nearest(FRACTIONS, ([a, b]) => a / b);
  return `about ${part} in ${whole}`;
}

const upper = (text: string) => text.replace(/^./, (first) => first.toUpperCase());
/** "about 1 in 60 (1.6%)". A bare "none" needs no percentage. */
const odds = (rate: number) => (rate <= 0 ? "none" : `${oneIn(rate)} (${percent(rate)})`);

const CAUSE_WORDS: Record<CauseKey, string> = {
  carrier_share: "the airline itself",
  late_aircraft_share: "a late inbound aircraft",
  nas_share: "the air traffic system (NAS)",
  weather_share: "extreme weather",
  security_share: "security",
};

/** The two parts of the trip that move the estimate most, in the direction it moved. */
export function drivers(score: Pick<TripScore, "factors" | "probability" | "average">): { words: string[]; higher: boolean } {
  const higher = score.probability >= score.average;
  const names: Record<string, (value: string) => string> = {
    carrier: (value) => `flying ${CARRIERS[value] ?? value}`,
    origin_airport_id: () => "the departure airport",
    dest_airport_id: () => "the arrival airport",
    month: (value) => monthName(Number(value)),
    day_of_week: (value) => `${weekdayName(Number(value))}s`,
    departure_hour: (value) => `a ${hourLabel(Number(value))} departure`,
    distance: () => "the distance",
  };
  const words = score.factors
    .filter((factor) => (higher ? factor.logOdds > 0.05 : factor.logOdds < -0.05))
    .sort((a, b) => Math.abs(b.logOdds) - Math.abs(a.logOdds))
    .slice(0, 2)
    .map((factor) => names[factor.feature]!(factor.value));
  return { words, higher };
}

export interface SummaryInput {
  /** "from Indianapolis to Newark", or "from Indianapolis". */
  where: string;
  counts: Counts;
  causes: CauseShares;
  /** The records for the chosen month, and for the chosen weekday and time. */
  observed: Observed[];
  score: TripScore | null;
  window: DataWindow;
}

/** What usually happens, what might happen, and what that is based on. Every number is a past count or rate. */
export function summarize({ where, counts, causes, observed, score, window }: SummaryInput): { story: string[]; basis: string[] } {
  const late = lateRate(counts);
  const severe = threeHourLateRate(counts);
  const canceled = cancelRate(counts);
  const story: string[] = [];

  if (counts.completed_n < FEW || late === null || severe === null || canceled === null) {
    const some = (n: number) => (n === 0 ? "none" : count(n));
    const flights = counts.n === 1 ? "flight is" : "flights are";
    story.push(
      `Only ${count(counts.n)} ${flights} on record ${where}, too few to say what usually happens.`,
      `Of ${count(counts.completed_n)} completed ${counts.completed_n === 1 ? "flight" : "flights"}, ${some(counts.delayed_15_n)} landed 15+ minutes late and ${some(threeHourLateCount(counts))} landed 3+ hours late. ${upper(some(counts.cancelled_n))} ${counts.cancelled_n === 1 ? "was" : "were"} canceled.`,
    );
  } else {
    const usable = observed.filter((row) => row.completed >= FEW);
    const [first] = usable;
    if (!first) story.push(`${upper(oneIn(late))} flights ${where} ${late > 0 ? `(${percent(late)}) ` : ""}land 15+ minutes late.`);
    else {
      const named = (row: Observed) => (/^[A-Z][a-z]+$/.test(row.label) && !row.label.endsWith("s") ? `in ${row.label}` : `on ${row.label.replace(/^All/, "all")}`);
      const rate = (row: Observed) => row.late / row.completed;
      const opening = usable.length === 1
        ? `${upper(oneIn(rate(first)))} flights ${where} land 15+ minutes late ${named(first)} (${percent(rate(first))})`
        : `Flights ${where} land 15+ minutes late ${inWords(usable.map((row) => `${percent(rate(row))} of the time ${named(row)}`))}`;
      story.push(`${opening}, against ${oneIn(late)} (${percent(late)}) overall.`);
    }
    for (const row of observed) {
      if (row.completed < FEW) {
        story.push(row.completed ? `Only ${count(row.completed)} completed ${row.completed === 1 ? "flight matches" : "flights match"} “${row.label}”, too few to trust.` : `No flights on record match “${row.label}”.`);
      }
    }
    if (score) {
      const { words, higher } = drivers(score);
      const linked = words.length ? `, with ${inWords(words)} linked to ${higher ? "higher" : "lower"} odds than on a typical flight` : "";
      story.push(`The baseline estimate for the whole trip is ${percent(score.probability)}${linked}.`);
    }
    // Different totals: 3+ hours late is a share of completed flights, canceled a share of scheduled ones.
    const long = `${oneIn(severe)} completed flights ${severe > 0 ? `(${percent(severe)}) ` : ""}land 3+ hours late`;
    story.push(
      severe === 0
        ? `${observed.length ? "Across all dates, no" : "No"} completed flight landed 3+ hours late, and ${odds(canceled)} ${canceled === 0 ? "were" : "are"} canceled.`
        : `${observed.length ? `Across all dates, ${long}` : upper(long)}, and ${odds(canceled)} are canceled.`,
    );
  }

  const basis = [`Based on ${count(counts.n)} past nonstop ${counts.n === 1 ? "flight" : "flights"} only, ${shortMonth(window.first_month)}–${shortMonth(window.last_month)}, not today's weather or connections.`];
  const lead = CAUSES.reduce((best, cause) => ((causes[cause.key] ?? 0) > (causes[best.key] ?? 0) ? cause : best));
  if (causes.cause_minutes && counts.completed_n >= FEW) {
    basis.push(`The top reported cause of delay is ${CAUSE_WORDS[lead.key]}, with ${percent(causes[lead.key])} of delay minutes.`);
    if (lead.key === "nas_share") basis.push("Ordinary weather is counted in air traffic.");
  }
  return { story, basis };
}
