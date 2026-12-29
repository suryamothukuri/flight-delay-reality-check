import type { DepWindow } from "../exports/types";

export interface Place {
  iata: string;
  /** The code typed, when it is an older code for this airport (PBI is now DJT). */
  viaAlias?: string;
  /** Other airports the same words could mean, busiest first. */
  alternatives: string[];
  /** Why this airport stands for a city with several: the busiest nonstop route, or the one the named airline flies most. */
  chosenBy?: "busiest" | "airline";
}

export interface ParsedQuery {
  origin: Place | null;
  dest: Place | null;
  /** Where the trip ends when only a state or territory was named, such as FL. Never set together with `dest`. */
  state?: string;
  month: number | null;
  /** 1 = Monday. */
  weekday: number | null;
  window: DepWindow | null;
  /** The hour given to the risk model: the one typed, or a stand-in for the window. */
  hour: number | null;
  /** True when `hour` stands in for a phrase like "evening" rather than a typed time. */
  hourIsRepresentative: boolean;
  carrier: string | null;
  /** Words the parser could not use, shown to the person. */
  unresolved: string[];
  /** The month comes from a full date, a holiday or a word like "tomorrow". The data has whole months only, so the page says so. */
  exactDate?: true;
  /** The question asks for the best or worst day or time, which the Timing tab answers. */
  asksWhen?: true;
}

export interface QueryParser {
  parse(text: string): ParsedQuery | Promise<ParsedQuery>;
}
