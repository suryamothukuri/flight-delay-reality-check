import type { DepWindow } from "../exports/types";

export interface Place {
  iata: string;
  /** The code typed, when it is an older code for this airport (PBI is now DJT). */
  viaAlias?: string;
  /** Other airports the same words could mean, busiest first. */
  alternatives: string[];
}

export interface ParsedQuery {
  origin: Place | null;
  dest: Place | null;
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
}

/** Phase 3B can add a remote parser behind this same interface. */
export interface QueryParser {
  parse(text: string): ParsedQuery | Promise<ParsedQuery>;
}
