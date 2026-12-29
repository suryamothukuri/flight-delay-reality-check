import type { DepWindow } from "../exports/types";
import { MONTHS, WEEKDAYS, windowForHour, windowInfo } from "../lib/time";
import { normalize, type PlaceIndex } from "./places";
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
const FILLER = new Set(
  "a an the in on at of for and by around about flight flights flying fly airline airlines air lines leaving departing going airport international my trip i am im is it next this via with to from into between nonstop direct time day s".split(" "),
);
const AIRPORT = new Set(["airport", "international"]);
const FROM = new Set(["from", "leaving", "departing"]);
const TO = new Set(["to", "into"]);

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

/** Deterministic parser: no network, same answer every time. */
export function createLocalParser(places: PlaceIndex): LocalParser {
  return {
    parse(text) {
      const result: ParsedQuery = {
        origin: null, dest: null, month: null, weekday: null, window: null,
        hour: null, hourIsRepresentative: false, carrier: null, unresolved: [],
      };
      // Dashes and arrows between places mean "to".
      const typed = text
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

      for (let i = 0; i < tokens.length; ) {
        const token = tokens[i]!;
        const previous = tokens[i - 1] ?? "";
        const afterTo = TO.has(previous);
        const afterFrom = FROM.has(previous);
        const anchored = afterTo || afterFrom || TO.has(tokens[i + 1] ?? "");

        const carrier = CARRIER_WORDS[token] ?? CARRIER_CODES[typed[i]!];
        if (carrier && !(afterTo && !CARRIER_WORDS[token])) {
          result.carrier ??= carrier;
          i += 1;
          continue;
        }

        const match = places.match(tokens, i, anchored, typed);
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
          const slot = afterTo ? "dest" : afterFrom ? "origin" : result.origin ? "dest" : "origin";
          if (result[slot]) result.unresolved.push(typed.slice(i, i + match.length).join(" "));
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
        const month = nameIndex(MONTHS, token);
        if (weekday) result.weekday ??= weekday;
        else if (month) result.month ??= month;
        else if (!FILLER.has(token)) result.unresolved.push(typed[i]!);
        i += 1;
      }
      return result;
    },
  };
}
