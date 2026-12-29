import { count, percent } from "./format";

const ONE_IN = [4, 5, 6, 7, 8, 9, 10, 12, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200, 250, 300, 400, 500, 750, 1000];

/** The nearest easy odds: 0.425 to "about 4 in 10", 0.163 to "about 1 in 6", 0.016 to "about 1 in 60". */
export function oneIn(rate: number): string {
  if (rate <= 0) return "none";
  if (rate >= 0.95) return "nearly all";
  if (rate < 1 / 1000) return "fewer than 1 in 1,000";
  if (rate >= 0.275) return `about ${Math.round(rate * 10)} in 10`;
  const off = (n: number) => Math.abs(Math.log(1 / n / rate));
  return `about 1 in ${count(ONE_IN.reduce((best, n) => (off(n) < off(best) ? n : best)))}`;
}

/** "about 1 in 6 flights", or "no flights". */
export const flightsIn = (rate: number) => `${rate <= 0 ? "no" : oneIn(rate)} flights`;

/** The rounded percentage beside the odds: "roughly 42%", or "roughly 1.8%" where a whole number says too little. */
export const roughly = (rate: number) => `roughly ${percent(rate, rate < 0.0995 ? 1 : 0)}`;
