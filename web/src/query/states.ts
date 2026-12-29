import type { AirportLabel } from "../exports/types";

/** States and territories by postal code. Two-letter codes are never read from a search: too many are words (IN, OR, ME). */
export const STATES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "Washington, DC", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa", KS: "Kansas",
  KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota", MS: "Mississippi",
  MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey", NM: "New Mexico", NY: "New York State",
  NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon", PA: "Pennsylvania", RI: "Rhode Island",
  SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah", VT: "Vermont", VA: "Virginia", WA: "Washington State",
  WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
  AS: "American Samoa", GU: "Guam", MP: "Northern Mariana Islands", PR: "Puerto Rico", VI: "U.S. Virgin Islands",
};
/** Names with "the" in a sentence. */
export const stateInWords = (code: string) => (code === "VI" || code === "MP" ? `the ${STATES[code]}` : STATES[code]!);

/** Other full names. "New York" and "Washington" alone stay cities, so those states need the word "state". */
const ALSO: Record<string, string> = {
  "us virgin islands": "VI", "virgin islands": "VI", usvi: "VI", "hawaiian islands": "HI",
  "mariana islands": "MP", "northern marianas": "MP", cnmi: "MP",
};
const NAMES = new Map([
  ...Object.entries(STATES).filter(([code]) => code !== "DC").map(([code, name]) => [name.toLowerCase().replace(/\./g, ""), code] as const),
  ...Object.entries(ALSO),
]);
const LONGEST = Math.max(...[...NAMES.keys()].map((name) => name.split(" ").length));

/** The longest state or territory name starting at tokens[start], so West Virginia is not Virginia. */
export function matchState(tokens: string[], start: number): { state: string; length: number } | null {
  for (let length = Math.min(LONGEST, tokens.length - start); length > 0; length--) {
    const state = NAMES.get(tokens.slice(start, start + length).join(" "));
    if (state) return { state, length };
  }
  return null;
}

/** "US-FL" to FL, and "PR-U-A" to PR. */
export const stateOf = ({ region }: Pick<AirportLabel, "region">) => (region.startsWith("US-") ? region.slice(3) : region.slice(0, 2));
