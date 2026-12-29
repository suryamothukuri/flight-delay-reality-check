import type { DepWindow } from "../exports/types";

/**
 * Rules for questions sent to the optional AI helper and for the answers it may give.
 * Used by both the browser and functions/api/parse.ts, so nothing here may touch browser globals.
 */
export const MIN_CHARS = 3;
export const MAX_CHARS = 200;
export const MAX_BODY_BYTES = 1024;
/** Longest place name kept from an answer. */
export const MAX_PLACE_CHARS = 40;

/** Place words, not airport codes to trust: the site's own parser turns them into airports. */
export interface AiAnswer {
  origin: string | null;
  dest: string | null;
  /** 1 = Monday. */
  weekday: number | null;
  month: number | null;
  window: DepWindow | null;
  hour: number | null;
  carrier: string | null;
}

const WINDOW_IDS: DepWindow[] = ["early_morning", "midday", "afternoon_evening", "late_night"];
const CARRIER_IDS = ["AA", "AS+HA", "B6", "DL", "F9", "G4", "NK", "UA", "WN"];

const orNull = (schema: object) => ({ anyOf: [schema, { type: "null" }] });
export const ANSWER_SCHEMA = {
  type: "object",
  properties: {
    origin: orNull({ type: "string" }),
    dest: orNull({ type: "string" }),
    weekday: orNull({ type: "integer" }),
    month: orNull({ type: "integer" }),
    window: orNull({ type: "string", enum: WINDOW_IDS }),
    hour: orNull({ type: "integer" }),
    carrier: orNull({ type: "string", enum: CARRIER_IDS }),
  },
  // The rest may be left out, so the model never has to fill in a date or an airline nobody mentioned.
  required: ["origin", "dest"],
};

/** Dates such as 2026-07-04 and 7/4/2026, which would otherwise look like long numbers. */
const DATES = /(?<!\d)(?:(?:19|20)\d{2}([-./])\d{1,2}\1\d{1,2}|\d{1,2}([-./])\d{1,2}\2(?:(?:19|20)\d{2}|\d{2}))(?!\d)/g;
/** What people put between the digits of one number. */
const GAP = String.raw`[\s().+/_\-\u2010-\u2015]`;
/** Seven or more digits, however they are split up: phone, Social Security and card numbers. */
const LONG_NUMBER = new RegExp(String.raw`\d(?:${GAP}*\d){6,}`);
/** "DL 1234", alone or before a year. Not "as 555-123-4567" or "as 123 45 6789", where the digits go on. */
const YEAR = String.raw`\s+20\d{2}(?!${GAP}*\d)`;
const FLIGHT = new RegExp(String.raw`\b(?:AA|AS|B6|DL|F9|G4|HA|NK|UA|WN)\s?\d{1,4}(?!\d)(?:(?=${YEAR})|(?!${GAP}+\d))`, "gi");

export type Refusal = "length" | "personal";

/** Why a question must not be sent, or null if it may be. */
export function refusal(text: string): Refusal | null {
  const { length } = text.trim();
  if (length < MIN_CHARS || length > MAX_CHARS) return "length";
  const plain = text.normalize("NFKC"); // full-width digits and signs become ordinary ones
  return plain.includes("@") || LONG_NUMBER.test(plain.replace(DATES, " ").replace(FLIGHT, " ")) ? "personal" : null;
}

const place = (value: unknown) => {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length >= 2 && text.length <= MAX_PLACE_CHARS && /^[\p{L}][\p{L} .,'’/-]*$/u.test(text) ? text : null;
};
const whole = (value: unknown, low: number, high: number) =>
  typeof value === "number" && Number.isInteger(value) && value >= low && value <= high ? value : null;
const oneOf = <Value extends string>(value: unknown, allowed: readonly Value[]) => allowed.find((item) => item === value) ?? null;

/** Keeps only allowed values. Null if nothing usable is left. */
export function cleanAnswer(raw: unknown): AiAnswer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const given = raw as Record<string, unknown>;
  const answer: AiAnswer = {
    origin: place(given.origin),
    dest: place(given.dest),
    weekday: whole(given.weekday, 1, 7),
    month: whole(given.month, 1, 12),
    window: oneOf(given.window, WINDOW_IDS),
    hour: whole(given.hour, 0, 23),
    carrier: oneOf(given.carrier, CARRIER_IDS),
  };
  return Object.values(answer).some((value) => value !== null) ? answer : null;
}
