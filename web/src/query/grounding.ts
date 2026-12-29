import { windowForHour } from "../lib/time";
import type { AiAnswer } from "./aiAnswer";

/**
 * Checks the AI helper's answer against the question itself. A small model fills in days, months, times and airlines
 * nobody mentioned, whatever its instructions say, so each of those is dropped unless the question has words for it.
 * Used by functions/api/parse.ts before it answers, and again in the browser. No browser globals here.
 */

const MONTH_NAMES = "january|february|march|april|may|june|july|august|september|october|november|december";
const DAY_NAMES = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?";
const DAY_SHORT = "mon|tues?|wed|thu|thurs?|fri|sat|sun";
const FULL_MONTH = new RegExp(`^(?:${MONTH_NAMES.replace("may|", "")})$`, "i");
const SHORT_MONTH = /^(?:jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)$/i;
const FULL_DAY = new RegExp(`^${DAY_NAMES}$`, "i");
const SHORT_DAY = new RegExp(`^(?:${DAY_SHORT})$`, "i");
/** Short days and months that are also airport codes: San Antonio, Hailey, Jackson and Decatur, for example. */
const ALSO_CODES = /^(?:sat|sun|mon|jan|dec)$/i;

const HOLIDAY = new RegExp(
  [
    "christmas", "xmas", "thanksgiving", String.raw`new\s+year['’]?s?`, "halloween", "easter", "juneteenth", String.raw`cinco\s+de\s+mayo`,
    String.raw`valentine['’]?s?`, String.raw`(?:memorial|labou?r|independence|veterans?['’]?|presidents?['’]?|mlk|columbus|st\.?\s+patrick['’]?s)\s+day`,
    String.raw`(?:fourth|4th)\s+of\s+july`, "hanukkah",
  ].map((words) => String.raw`\b${words}\b`).join("|"),
  "i",
);
const RELATIVE_DAY = new RegExp(String.raw`\b(?:today|tonight|tomorrow|(?:this|next)\s+(?:${DAY_NAMES}|${DAY_SHORT}))\b`, "i");
const RELATIVE_MONTH = /\b(?:this|next)\s+month\b/i;

const CLOCK = new RegExp(
  [
    String.raw`(?<![\d:/.])(?:1[0-2]|0?[1-9])(?::[0-5]\d)?\s*[ap](?:\.\s?)?m\b`, // 6 pm, 5:30am, 6 p.m.
    String.raw`(?<![\d:/.])(?:[01]?\d|2[0-3]):[0-5]\d(?![\d:])`, // 14:00
    String.raw`\b(?:1[0-2]|[1-9])\s+o['’]?\s?clock\b`,
    String.raw`\b(?:noon|midnight)\b`,
  ].join("|"),
  "i",
);
/** "Early" counts, but not in "early December" or "early next week". */
const TIME_WORD = new RegExp(
  String.raw`\b(?:mornings?|afternoons?|evenings?|nights?|tonight|overnight|lunchtime|mid-?day|dawn|dusk|red[\s-]?eyes?|early(?!\s+(?:in|on|next|this|20\d\d|${MONTH_NAMES}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b))\b`,
  "i",
);

/** A two-letter code alone or in a flight number such as "DL1234". */
const code = (letters: string) => String.raw`\b${letters}\d{0,4}\b`;
const any = (...parts: string[]) => new RegExp(parts.join("|"), "i");
/** Names, nicknames and codes no one would type for anything else. AA, AS and HA are handled apart. */
const CARRIER_NAMES: Record<string, RegExp> = {
  AA: any(String.raw`\bamerican\b(?!\s+samoa)`),
  "AS+HA": any(
    String.raw`\bhawaiian\b(?!\s+islands?)`, String.raw`\balaska\s+air(?:lines?)?\b`,
    // Alone, "Alaska" is the state unless it stands where an airline does: "on Alaska", "Alaska from Seattle".
    String.raw`\b(?:on|with|via|by|fly|flying|take|taking|book|booking)\s+alaska\b`, String.raw`^\s*alaska\s+(?:from|flights?)\b`,
  ),
  B6: any(String.raw`\bjet\s?blue\b`, code("b6")),
  DL: any(String.raw`\bdelta\b`, code("dl")),
  F9: any(String.raw`(?<!\b(?:last|final)\s+)\bfrontier\b`, code("f9")), // "the last frontier" is Alaska
  G4: any(String.raw`\ballegiant\b`, code("g4")),
  NK: any(String.raw`\bspirit\b`, code("nk")),
  UA: any(String.raw`\bunited\b(?!\s+states)`, code("ua")),
  WN: any(String.raw`(?<!\bthe\s+)\bsouthwest\b(?!\s+florida)`, String.raw`\bswa\b`, code("wn")),
};
/** Codes that are also words or parts of words: capitals only, and "AS" in an all-capitals question needs a flight number. */
const STRICT_CODES: Record<string, string[]> = { AA: ["AA"], "AS+HA": ["AS", "HA"] };

function mentionsCarrier(text: string, carrier: string) {
  if (CARRIER_NAMES[carrier]?.test(text)) return true;
  const shouting = !/[a-z]/.test(text);
  return (STRICT_CODES[carrier] ?? []).some((letters) =>
    new RegExp(shouting && letters !== "AA" ? String.raw`\b${letters}\s?\d{1,4}\b` : code(letters)).test(text));
}

/** Whether a short form such as "sat" is meant as a day or month here, not as an airport or an everyday word. */
function isShortDate(words: string[], i: number) {
  const word = words[i]!;
  const [before, after] = [(words[i - 1] ?? "").toLowerCase(), (words[i + 1] ?? "").toLowerCase()];
  if (/^(?:from|to|into|via|leaving|departing)$/.test(before) || (after === "to" && ALSO_CODES.test(word))) return false;
  if (ALSO_CODES.test(word) && word === word.toUpperCase() && !/^\d/.test(after)) return false;
  if (/^sun$/i.test(word) && (before === "the" || /^(?:city|valley|belt|country)$/.test(after))) return false;
  return !(/^mar$/i.test(word) && before === "del");
}

/** "May" with a capital, or "in may". Not "may I" or "you may want". */
function isMay(words: string[], i: number) {
  const [before, after] = [(words[i - 1] ?? "").toLowerCase(), (words[i + 1] ?? "").toLowerCase()];
  if (words[i]!.toLowerCase() !== "may" || /^(?:i|we|you|he|she|it|they|be|have|want|need|not)$/.test(after)) return false;
  return words[i]!.startsWith("M") || /^(?:in|during|early|mid|late|this|next|of|by|\d{1,2}(?:st|nd|rd|th)?)$/.test(before) || /^\d/.test(after);
}

/** 12/20, 7/4/2026 and 2026-12-20. Not 24/7. */
const hasNumericDate = (text: string) =>
  [...text.matchAll(/(?<![\d/-])(?:20\d{2}-(\d{1,2})-(\d{1,2})|(\d{1,2})\/(\d{1,2})(?:\/(?:20)?\d{2})?)(?![\d/-])/g)].some(([, a, b, c, d]) => {
    const [month, day] = [Number(a ?? c), Number(b ?? d)];
    return month >= 1 && month <= 12 && day >= 1 && day <= 31;
  });

/** Which kinds of detail the question itself mentions. */
export function mentions(question: string) {
  const text = question.normalize("NFKC");
  const words = text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const some = (test: (i: number) => boolean) => words.some((_, i) => test(i));
  const relative = RELATIVE_DAY.test(text);
  const clock = CLOCK.test(text);
  return {
    month: relative || RELATIVE_MONTH.test(text) || HOLIDAY.test(text) || hasNumericDate(text) ||
      some((i) => FULL_MONTH.test(words[i]!) || isMay(words, i) || (SHORT_MONTH.test(words[i]!) && isShortDate(words, i))),
    weekday: relative || some((i) => FULL_DAY.test(words[i]!) || (SHORT_DAY.test(words[i]!) && isShortDate(words, i))),
    clock,
    time: clock || TIME_WORD.test(text),
    carrier: (id: string) => mentionsCarrier(text, id),
  };
}

/** The answer without anything the question never mentioned. Null if nothing is left. Places stay: our own parser checks those. */
export function ground(question: string, answer: AiAnswer): AiAnswer | null {
  const said = mentions(question);
  const { hour, window, carrier } = answer;
  const kept: AiAnswer = {
    ...answer,
    month: said.month ? answer.month : null,
    weekday: said.weekday ? answer.weekday : null,
    // "At dawn" gives a part of the day. An exact hour needs a clock time.
    hour: said.clock ? hour : null,
    window: said.time ? (window ?? (hour === null ? null : windowForHour(hour))) : null,
    carrier: carrier !== null && said.carrier(carrier) ? carrier : null,
  };
  return Object.values(kept).some((value) => value !== null) ? kept : null;
}
