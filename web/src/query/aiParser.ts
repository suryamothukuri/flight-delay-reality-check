import { windowForHour, windowInfo } from "../lib/time";
import { cleanAnswer, refusal, type AiAnswer } from "./aiAnswer";
import type { LocalParser } from "./localParser";
import type { ParsedQuery, Place } from "./types";

const TIMEOUT_MS = 3000;
const MAX_PER_VISIT = 10;
let asked = 0;

/** Asks the helper. Null for every kind of failure, because the site's own reading is always there. */
async function ask(text: string): Promise<AiAnswer | null> {
  if (refusal(text) || asked >= MAX_PER_VISIT) return null;
  asked += 1;
  try {
    const response = await fetch("/api/parse", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: text.trim() }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok || !response.headers.get("content-type")?.includes("json")) return null;
    return cleanAnswer(((await response.json()) as { answer?: unknown }).answer);
  } catch {
    return null;
  }
}

const same = (a: Place, b: Place | null) => !!b && (a.iata === b.iata || a.alternatives.includes(b.iata));

/**
 * Adds the helper's reading to our own. Ours wins wherever it found something, and the helper's places only count if
 * our parser knows them. Null if that does not add an airport, or if the two readings disagree.
 */
export function merge(text: string, own: ParsedQuery, answer: AiAnswer, parser: LocalParser): ParsedQuery | null {
  const origin = answer.origin ? parser.parse(`from ${answer.origin}`).origin : null;
  const dest = answer.dest ? parser.parse(`to ${answer.dest}`).dest : null;
  let ends: Pick<ParsedQuery, "origin" | "dest">;
  if (own.origin) {
    // Unless "from" stands before it, our parser takes the first place it knows as the start, which may be wrong.
    const after = /\b(?:from|leaving|departing)\b(.*)$/is.exec(text)?.[1];
    const guessed = !after || !same(own.origin, parser.parse(`from ${after}`).origin);
    if (guessed && origin && same(own.origin, dest)) ends = { origin, dest: own.origin };
    else if (origin && !same(own.origin, origin)) return null;
    else ends = { origin: own.origin, dest };
  } else if (own.dest) {
    if (dest && !same(own.dest, dest)) return null;
    ends = { origin, dest: own.dest };
  } else ends = { origin, dest };
  const found = (query: Pick<ParsedQuery, "origin" | "dest">) => Number(!!query.origin) + Number(!!query.dest);
  if (found(ends) <= found(own) || ends.origin?.iata === ends.dest?.iata) return null;

  const window = answer.hour !== null ? windowForHour(answer.hour) : answer.window;
  const time = own.window || !window
    ? { window: own.window, hour: own.hour, hourIsRepresentative: own.hourIsRepresentative }
    : { window, hour: answer.hour ?? windowInfo(window).representativeHour, hourIsRepresentative: answer.hour === null };
  return {
    ...ends, ...time,
    weekday: own.weekday ?? answer.weekday, month: own.month ?? answer.month, carrier: own.carrier ?? answer.carrier,
    unresolved: [],
  };
}

export async function askHelper(text: string, own: ParsedQuery, parser: LocalParser): Promise<ParsedQuery | null> {
  const answer = await ask(text);
  return answer && merge(text, own, answer, parser);
}
