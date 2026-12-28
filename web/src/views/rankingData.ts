import { MONTHS } from "../lib/time";

/** Whole-number axis ends, in percent, around the given rates. Always at least one step wide. */
export function rateBounds(rates: readonly number[], step = 5): [number, number] {
  const low = Math.floor((Math.min(...rates) * 100) / step) * step;
  const high = Math.ceil((Math.max(...rates) * 100) / step) * step;
  return [low, high > low ? high : low + step];
}

/** "6.2 points better here": how a late rate compares with the same airline's nationwide rate. */
export function pointsHere(here: number, nationwide: number): string {
  const gap = ((here - nationwide) * 100).toFixed(1);
  if (Number(gap) === 0) return "same as nationwide";
  const size = gap.replace("-", "");
  return `${size} ${size === "1.0" ? "point" : "points"} ${Number(gap) < 0 ? "better" : "worse"} here`;
}

/** One sentence on how many airlines are late less often here than across the country. */
export function hereInWords(rows: readonly { name: string; here: number; nationwide: number }[]): string {
  const better = rows.filter((row) => row.here < row.nationwide).length;
  const how = (word: string) => `late ${word} often here than across the country.`;
  if (rows.length === 1) return `${rows[0]!.name} is ${how(better ? "less" : "more")}`;
  const all = rows.length === 2 ? "Both airlines" : `All ${rows.length} airlines`;
  if (better === rows.length) return `${all} are ${how("less")}`;
  if (better === 0) return `${all} are ${how("more")}`;
  return `${better} of ${rows.length} airlines ${better === 1 ? "is" : "are"} ${how("less")}`;
}

/** "2026-05-01" to "May 1, 2026". */
export function longDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number);
  return `${MONTHS[month! - 1]} ${day}, ${year}`;
}
