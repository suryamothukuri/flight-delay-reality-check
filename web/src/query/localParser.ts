import type { DepWindow } from "../exports/types";
import { MONTHS, monthName, WEEKDAYS, windowForHour, windowInfo } from "../lib/time";
import { normalize, type PlaceIndex } from "./places";
import { matchState, stateOf } from "./states";
import type { ParsedQuery, Place, QueryParser } from "./types";

const CARRIER_WORDS: Record<string, string> = {
  american: "AA", united: "UA", delta: "DL", southwest: "WN", alaska: "AS+HA", hawaiian: "AS+HA",
  jetblue: "B6", frontier: "F9", spirit: "NK", allegiant: "G4",
};
const CARRIER_CODES: Record<string, string> = {
  AA: "AA", UA: "UA", DL: "DL", WN: "WN", AS: "AS+HA", HA: "AS+HA", B6: "B6", F9: "F9", NK: "NK", G4: "G4",
};
/** Phrases for a part of the day. An hour is given when the window's usual stand-in would be wrong. */
const TIME_PHRASES: [string, DepWindow, number?][] = [
  ["early morning", "early_morning", 6],
  ["late morning", "midday", 10],
  ["late afternoon", "afternoon_evening", 17],
  ["late night", "late_night"],
  ["red eye", "late_night", 23],
  ["redeye", "late_night", 23],
  ["overnight", "late_night", 23],
  ["morning", "early_morning"],
  ["midday", "midday"],
  ["lunchtime", "midday"],
  ["afternoon", "afternoon_evening", 16],
  ["evening", "afternoon_evening"],
  ["night", "late_night"],
];
/** Holidays, by month only. Longer names come first. */
const HOLIDAYS: [string, number][] = [
  ["christmas eve", 12], ["christmas day", 12], ["christmas", 12], ["xmas", 12],
  ["new years eve", 12], ["new year eve", 12], ["new years day", 1], ["new years", 1], ["new year", 1],
  ["thanksgiving day", 11], ["thanksgiving", 11], ["memorial day", 5], ["labor day", 9],
  ["independence day", 7], ["fourth of july", 7],
];
const FILLER = new Set(
  ("a an the in on at of for and by around about flight flights flying fly airline airlines air lines leaving departing going airport international my trip i am im is it next this via with to from into between nonstop direct time day s " +
    "best worst good bad what whats which when how are was be do does did can could should would will we you me go travel traveling travelling get getting may take taking book booking please somewhere anywhere state often usually late delay delays delayed").split(" "),
);

const FLY = "(?:fly|flying|travel|travell?ing|go|going|leave|leaving|depart|departing)";
const WHICH = "(?:days?|times?|weekdays?|hours?)(?:\\s+of\\s+(?:the\\s+)?(?:day|week))?";
/** "What's the best day to fly", "which day is worst", "when should I fly": asks when, and names no place. */
const ASKS_WHEN = new RegExp(
  [
    String.raw`\b(?:(?:what|which|when)(?:['’]?s|\s+is|\s+are)?\s+)?(?:the\s+)?(?:best|worst)\s+${WHICH}(?:\s+(?:to|for)\s+${FLY})?\b`,
    String.raw`\b(?:what|which)\s+${WHICH}\s+(?:(?:is|are)\s+(?:the\s+)?(?:best|worst)(?:\s+(?:to|for)\s+${FLY})?|(?:to|should\s+(?:i|we))\s+${FLY})\b`,
    String.raw`\bwhen\s+(?:to|should\s+(?:i|we)|is\s+it\s+best\s+to)\s+${FLY}\b`,
  ].join("|"),
  "gi",
);

/** Before a word such as "day", these show that it is not Dayton. */
const POINTS_AT_WORD = new Set("best worst what whats which the a any every each this next that same good bad one per".split(" "));
/** After "to", these show that "to" does not lead to a place: "a day to fly". */
const VERBS = new Set("fly flying go travel leave depart get take book be avoid visit see do".split(" "));

const LONGEST = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const isDay = (month: number, token: string | undefined) => {
  const day = Number(/^(\d{1,2})(?:st|nd|rd|th)?$/.exec(token ?? "")?.[1]);
  return day >= 1 && day <= LONGEST[month - 1]!;
};
/** Turns 12/20, 7/4/2026 and 2026-12-20 into "December 20". Anything that is not a date stays as typed. */
const spellDates = (text: string) => {
  const spell = (typed: string, month: string, day: string) =>
    Number(month) >= 1 && Number(month) <= 12 && isDay(Number(month), day) ? ` ${monthName(Number(month))} ${Number(day)} ` : typed;
  return text
    .replace(/(?<![\d/-])20\d{2}-(\d{1,2})-(\d{1,2})(?![\d/-])/g, spell)
    .replace(/(?<![\d/-])(\d{1,2})\/(\d{1,2})(?:\/(?:20)?\d{2})?(?![\d/-])/g, spell);
};

/**
 * "this" is the first such weekday from today on. "next" is the one in the calendar week after this one, so on a
 * Tuesday "next Friday" is ten days away. Only the month and the weekday are used.
 */
function relativeDay(today: Date, word: string, weekday: number): Date {
  const now = today.getDay() || 7; // 1 = Monday
  const ahead = word === "next" ? 7 - now + weekday : (weekday - now + 7) % 7;
  return new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead);
}
/** After "may", these show that it is not the month: "where may I fly". */
const AFTER_MAY = new Set("i we you he she it they be have want need not".split(" "));
const AIRPORT = new Set(["airport", "international"]);
const FROM = new Set(["from", "leaving", "departing"]);
const TO = new Set(["to", "into"]);
/** Before a state's name, these show that it is a place. Without them, "Alaska" is the airline. */
const TO_STATE = new Set(["to", "into", "in", "visit", "visiting"]);
/** Between those words and the name: "to the state of Florida". */
const BEFORE_STATE = new Set(["the", "state", "of"]);
const AIRLINE = new Set(["air", "airline", "airlines"]);

const nameIndex = (names: readonly string[], token: string) => {
  const at = names.findIndex((name) => {
    const full = name.toLowerCase();
    return token === full || token === `${full}s` || (token.length >= 3 && token.length <= 5 && full.startsWith(token));
  });
  return at < 0 ? null : at + 1;
};

function readClock(token: string, next: string | undefined): { hour: number; used: number } | null {
  if (token === "noon") return { hour: 12, used: 1 };
  if (token === "midnight") return { hour: 0, used: 1 };
  const match = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(token);
  if (!match) return null;
  const suffix = match[3] ?? (next === "am" || next === "pm" ? next : undefined);
  const hour = Number(match[1]);
  if (Number(match[2] ?? 0) > 59) return null;
  if (suffix) {
    if (hour < 1 || hour > 12) return null;
    return { hour: (hour % 12) + (suffix === "pm" ? 12 : 0), used: match[3] ? 1 : 2 };
  }
  // A bare "7" could be morning or evening, so only 24-hour times count without AM or PM.
  return match[2] && hour < 24 ? { hour, used: 1 } : null;
}

/** Narrows the shared interface: this parser answers at once. */
export interface LocalParser extends QueryParser {
  parse(text: string): ParsedQuery;
}

/** Deterministic parser: no network. The clock is used only for words like "tomorrow". */
export function createLocalParser(places: PlaceIndex, now: () => Date = () => new Date()): LocalParser {
  return {
    parse(text) {
      const result: ParsedQuery = {
        origin: null, dest: null, month: null, weekday: null, window: null,
        hour: null, hourIsRepresentative: false, carrier: null, unresolved: [],
      };
      // Dashes and arrows between places mean "to".
      const typed = spellDates(text)
        .replace(ASKS_WHEN, () => {
          result.asksWhen = true;
          return " ";
        })
        .replace(/\s*(?:→|–|—|->|>)\s*/g, " to ")
        .replace(/\b(?!red-eye)([A-Za-z]{3})-([A-Za-z]{3})\b/gi, "$1 to $2")
        .split(/[\s,;/]+/)
        .flatMap((word) => {
          const clean = word.replace(/[^\p{L}\p{N}:]+/gu, " ").trim();
          return /['’.]/.test(word) ? [word.replace(/['’.]/g, "")] : clean.split(" ");
        })
        .filter((word) => normalize(word));
      const tokens = typed.map(normalize);
      /** The place read last, and where its words ended. */
      let last: { slot: "origin" | "dest"; end: number } | null = null;
      /** The day meant by "tomorrow" or "next Friday". */
      let relative: Date | null = null;
      // In a question typed all in capitals, capitals say nothing about codes.
      const shouting = typed.every((word) => word === word.toUpperCase()) && tokens.some((word) => word.length > 3);
      const at = (words: string, i: number) => words.split(" ").every((word, k) => tokens[i + k] === word);

      for (let i = 0; i < tokens.length; ) {
        const token = tokens[i]!;
        const previous = tokens[i - 1] ?? "";
        const afterTo = TO.has(previous);
        const afterFrom = FROM.has(previous);
        const next = tokens[i + 1];

        const holiday = HOLIDAYS.find(([words]) => at(words, i));
        if (holiday) {
          result.month ??= holiday[1];
          result.exactDate = true;
          i += holiday[0].split(" ").length;
          continue;
        }
        // "December 20", "20 December" or "4th of July", with or without a year. "July 7 PM" is a time in July.
        const monthFirst = nameIndex(MONTHS, token);
        const gap = next === "of" ? 2 : 1;
        const monthAfter = nameIndex(MONTHS, tokens[i + gap] ?? "");
        const dated =
          monthFirst && isDay(monthFirst, next) && !/^[ap]m$/.test(tokens[i + 2] ?? "")
            ? { month: monthFirst, used: 2 }
            : monthAfter && isDay(monthAfter, token) ? { month: monthAfter, used: gap + 1 } : null;
        if (dated) {
          result.month ??= dated.month;
          result.exactDate = true;
          i += dated.used;
          if (/^20\d{2}$/.test(tokens[i] ?? "")) i += 1;
          continue;
        }
        if (token === "today" || token === "tomorrow") {
          const today = now();
          relative ??= new Date(today.getFullYear(), today.getMonth(), today.getDate() + Number(token === "tomorrow"));
          i += 1;
          continue;
        }
        if (token === "this" || token === "next") {
          const day = nameIndex(WEEKDAYS, next ?? "");
          if (day) relative ??= relativeDay(now(), token, day);
          if (next === "month") result.month ??= ((now().getMonth() + Number(token === "next")) % 12) + 1;
          if (day || next === "month") {
            i += 2;
            continue;
          }
        }

        // "day to Denver" starts in Dayton, but "best day to Denver" and "a day to fly" do not.
        const beforeTo = TO.has(next ?? "") && !POINTS_AT_WORD.has(previous) && !VERBS.has(tokens[i + 2] ?? "");
        const anchored = afterTo || afterFrom || beforeTo;
        const capitals = !shouting && typed[i] === token.toUpperCase();

        const match = places.match(tokens, i, anchored, capitals);
        const named = matchState(tokens, i);
        // A city wins over a state with the same name, and the longer name wins over the shorter: Kansas City, West Virginia.
        if (named && !(match && match.length >= named.length)) {
          const end = i + named.length;
          const inside = (place: Place | null) => (place ? [place.iata, ...place.alternatives].filter((code) => stateOf(places.byCode.get(code)!) === named.state) : []);
          let k = i - 1;
          while (BEFORE_STATE.has(tokens[k] ?? "")) k -= 1;
          const [into, outOf] = [TO_STATE.has(tokens[k] ?? ""), FROM.has(tokens[k] ?? "")];
          const read = last as { slot: "origin" | "dest"; end: number } | null;
          const beside = read?.end === i ? read.slot : null;
          const qualifies = beside !== null && inside(result[beside]).length > 0;
          const airline = named.length === 1 && CARRIER_WORDS[token] && (AIRLINE.has(next ?? "") || !(into || outOf || qualifies));
          if (!airline) {
            if (beside && qualifies) {
              // "Portland, Maine" is one place, and the state narrows it down.
              const [iata, ...alternatives] = inside(result[beside]);
              result[beside] = { ...result[beside]!, iata: iata!, alternatives };
              last = { slot: beside, end };
            } else if (!into && (outOf || (TO.has(tokens[end] ?? "") && !result.origin))) {
              // A whole state is too wide to start from.
              result.unresolved.push(typed.slice(i, end).join(" "));
            } else if (result.dest || result.state) {
              if (!inside(result.dest).length && result.state !== named.state) result.unresolved.push(typed.slice(i, end).join(" "));
            } else result.state = named.state;
            i = end;
            continue;
          }
        }

        const carrier = CARRIER_WORDS[token] ?? CARRIER_CODES[typed[i]!];
        if (carrier && !(afterTo && !CARRIER_WORDS[token])) {
          result.carrier ??= carrier;
          i += 1;
          continue;
        }

        if (match) {
          const [iata, ...alternatives] = match.iatas;
          const place: Place = { iata: iata!, alternatives };
          if (match.viaAlias) place.viaAlias = match.viaAlias;
          // "Chicago O'Hare" names one place twice, so the second name narrows down the first.
          const before = last && tokens.slice(last.end, i).every((word) => AIRPORT.has(word)) ? result[last.slot] : null;
          const shared = before ? [before.iata, ...before.alternatives].filter((code) => match.iatas.includes(code)) : [];
          if (last && before && shared.length) {
            result[last.slot] = { ...before, ...place, iata: shared[0]!, alternatives: shared.slice(1) };
            i += match.length;
            last.end = i;
            continue;
          }
          // "Florida, Orlando": the city says it better.
          const within = result.state && !afterFrom ? match.iatas.filter((code) => stateOf(places.byCode.get(code)!) === result.state) : [];
          if (within.length) {
            result.dest = { ...place, iata: within[0]!, alternatives: within.slice(1) };
            delete result.state;
            last = { slot: "dest", end: i + match.length };
            i += match.length;
            continue;
          }
          const slot = afterTo ? "dest" : afterFrom ? "origin" : result.origin ? "dest" : "origin";
          if (result[slot] || (slot === "dest" && result.state)) result.unresolved.push(typed.slice(i, i + match.length).join(" "));
          else {
            result[slot] = place;
            last = { slot, end: i + match.length };
          }
          i += match.length;
          continue;
        }

        const phrase = TIME_PHRASES.find(([words]) =>
          words.split(" ").every((word, k) => tokens[i + k] === word || tokens[i + k] === `${word}s`),
        );
        if (phrase) {
          const [words, window, hour] = phrase;
          if (result.window === null) {
            result.window = window;
            result.hour = hour ?? windowInfo(window).representativeHour;
            result.hourIsRepresentative = true;
          }
          i += words.split(" ").length;
          continue;
        }

        const clock = readClock(token, tokens[i + 1]);
        if (clock) {
          result.hour = clock.hour;
          result.window = windowForHour(clock.hour);
          result.hourIsRepresentative = false;
          i += clock.used;
          continue;
        }

        const weekday = nameIndex(WEEKDAYS, token);
        const month = token === "may" && AFTER_MAY.has(next ?? "") ? null : nameIndex(MONTHS, token);
        if (weekday) result.weekday ??= weekday;
        else if (month) result.month ??= month;
        else if (!FILLER.has(token)) result.unresolved.push(typed[i]!);
        i += 1;
      }
      if (relative) {
        result.weekday ??= relative.getDay() || 7;
        // "Next Friday in July" keeps the month that was named.
        if (result.month === null) {
          result.month = relative.getMonth() + 1;
          result.exactDate = true;
        }
      }
      return result;
    },
  };
}
