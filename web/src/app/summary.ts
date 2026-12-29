import type { CauseShares, Counts } from "../exports/types";
import { flightsIn } from "../lib/odds";
import { CAUSES, lateRate, type CauseKey } from "../lib/rates";

const FEW = 30;
/** Smaller gaps between two late rates are called "about the same". */
const SAME = 0.02;

const upper = (text: string) => text.replace(/^./, (first) => first.toUpperCase());

const CAUSE_WORDS: Record<CauseKey, string> = {
  carrier_share: "the airline itself",
  late_aircraft_share: "a late inbound aircraft",
  nas_share: "the air traffic system",
  weather_share: "extreme weather",
  security_share: "security",
};

export interface SummaryInput {
  /** "from Indianapolis to Newark", or "from Indianapolis". */
  where: string;
  counts: Counts;
  causes: CauseShares;
  /** The late rate of every U.S. domestic flight. */
  usual: number;
}

/** The takeaway in plain words. The exact rates and counts are in the boxes below it, so none are repeated here. */
export function summarize({ where, counts, causes, usual }: SummaryInput): string {
  const late = lateRate(counts);
  if (counts.completed_n < FEW || late === null) return `Too few flights are on record ${where} to say what usually happens.`;
  const gap = late - usual;
  const compared = Math.abs(gap) < SAME ? "about the same as" : gap > 0 ? "more often than" : "less often than";
  // The title above already names the route.
  const story = [`${upper(flightsIn(late))} ${late > 0 ? "land" : "landed"} late, ${compared} the typical U.S. flight.`];
  if (causes.cause_minutes) {
    const lead = CAUSES.reduce((best, cause) => ((causes[cause.key] ?? 0) > (causes[best.key] ?? 0) ? cause : best));
    story.push(`Biggest reported cause: ${CAUSE_WORDS[lead.key]}.`);
  }
  return story.join(" ");
}
