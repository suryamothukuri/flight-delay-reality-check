const MISSING = "n/a";
type Maybe = number | null | undefined;
const usable = (value: Maybe): value is number => typeof value === "number" && Number.isFinite(value);

const whole = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export const count = (value: Maybe) => (usable(value) ? whole.format(value) : MISSING);

/** 0.1834 to "18.3%". */
export const percent = (value: Maybe, digits = 1) =>
  usable(value) ? `${(value * 100).toFixed(digits)}%` : MISSING;

function signed(value: number, digits: number): string {
  const text = Math.abs(value).toFixed(digits);
  if (Number(text) === 0) return text;
  return `${value > 0 ? "+" : "−"}${text}`;
}

/** Two rates as a range: "4–7%". */
export const percentRange = (low: number, high: number) => `${(low * 100).toFixed(0)}–${percent(high, 0)}`;

/** A difference between two rates, in percentage points: 0.0411 to "+4.1". */
export const points = (value: Maybe, digits = 1) => (usable(value) ? signed(value * 100, digits) : MISSING);

export const signedMinutes = (value: Maybe, digits = 1) => (usable(value) ? signed(value, digits) : MISSING);

export const minutes = (value: Maybe, digits = 0) =>
  usable(value) ? `${value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}` : MISSING;

export const millions = (value: Maybe) => (usable(value) ? `${(value / 1e6).toFixed(1)} million` : MISSING);

/** "5 PM and 7 PM", "a, b and c". */
export const inWords = (items: readonly string[]) => (items.length < 3 ? items.join(" and ") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);
