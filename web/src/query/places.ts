import type { AirportLabel } from "../exports/types";

export interface Airport extends AirportLabel {
  /** 1–50 for airports with their own departures file, otherwise null. */
  rank: number | null;
}

export const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[.'’]/g, "")
    .replace(/[^a-z0-9:]+/g, " ")
    .trim();

/** Names people use that the airport list does not have. The first airport is the default. */
const NICKNAMES: Record<string, string[]> = {
  "new york": ["LGA", "JFK", "EWR"], "new york city": ["LGA", "JFK", "EWR"], nyc: ["LGA", "JFK", "EWR"],
  washington: ["DCA", "IAD", "BWI"], "washington dc": ["DCA", "IAD", "BWI"], dc: ["DCA", "IAD", "BWI"],
  dallas: ["DFW", "DAL"], "fort worth": ["DFW"], vegas: ["LAS"], philly: ["PHL"], "san fran": ["SFO"],
  sf: ["SFO"], "los angeles": ["LAX"], la: ["LAX"], ohare: ["ORD"], midway: ["MDW"], laguardia: ["LGA"],
  "la guardia": ["LGA"], kennedy: ["JFK"], dulles: ["IAD"], reagan: ["DCA"], "saint louis": ["STL"],
  "st paul": ["MSP"], "minneapolis st paul": ["MSP"], "ft lauderdale": ["FLL"], "ft myers": ["RSW"],
  "orange county": ["SNA"], "palm beach": ["DJT"], honolulu: ["HNL"], maui: ["OGG"], nola: ["MSY"],
  "salt lake": ["SLC"], cincinnati: ["CVG"], raleigh: ["RDU"], durham: ["RDU"], hobby: ["HOU"], logan: ["BOS"],
};

/** Codes that are also everyday words, days or months. They count as airports only next to from/to. */
const WORDY = new Set(
  "sat sun day jan art bet big bis bur cha cho cod dab ear eat elm far fat fay gum hob hot ink its lan law lit mob mot pie pit rap roc row sit tol tri yak sea san las den may mon out see for".split(" "),
);

export interface PlaceMatch {
  length: number;
  iatas: string[];
  viaAlias?: string;
}

export interface PlaceIndex {
  byCode: Map<string, Airport>;
  airports: Airport[];
  /** Longest place name starting at tokens[start], or null. `anchored` means it follows from/to. */
  match(tokens: string[], start: number, anchored: boolean, typed: string[]): PlaceMatch | null;
  suggest(fragment: string, limit?: number): Airport[];
}

export function buildPlaceIndex(labels: AirportLabel[], hubOrder: string[]): PlaceIndex {
  const airports: Airport[] = labels.map((label) => {
    const position = hubOrder.indexOf(label.iata);
    return { ...label, rank: position < 0 ? null : position + 1 };
  });
  const busiestFirst = (a: Airport, b: Airport) => (a.rank ?? 999) - (b.rank ?? 999) || a.iata.localeCompare(b.iata);
  airports.sort(busiestFirst);
  const byCode = new Map(airports.map((airport) => [airport.iata, airport]));
  const aliases = new Map<string, string>();
  const names = new Map<string, string[]>();
  const add = (name: string, iata: string) => {
    if (!name) return;
    const list = names.get(name) ?? [];
    if (!list.includes(iata)) names.set(name, [...list, iata]);
  };
  for (const airport of airports) {
    for (const alias of airport.aliases.split(",").filter(Boolean)) aliases.set(alias.trim().toLowerCase(), airport.iata);
    add(normalize(airport.municipality), airport.iata);
    for (const part of airport.municipality.split(/[/,-]/)) {
      // "Honolulu, Oahu" and "Raleigh/Durham" should answer to either part.
      if (part.trim().length > 3) add(normalize(part), airport.iata);
    }
  }
  for (const [name, iatas] of Object.entries(NICKNAMES)) {
    const known = iatas.filter((iata) => byCode.has(iata));
    if (known.length) names.set(name, [...known, ...(names.get(name) ?? []).filter((iata) => !known.includes(iata))]);
  }
  const longest = Math.max(...[...names.keys()].map((name) => name.split(" ").length));

  return {
    byCode,
    airports,
    match(tokens, start, anchored, typed) {
      for (let length = Math.min(longest, tokens.length - start); length > 0; length--) {
        const found = names.get(tokens.slice(start, start + length).join(" "));
        if (!found) continue;
        // "Portland, ME": a state right after the city narrows it down.
        const state = tokens[start + length];
        const inState = found.filter((iata) => byCode.get(iata)?.region.slice(3).toLowerCase() === state);
        return inState.length
          ? { length: length + 1, iatas: inState }
          : { length, iatas: found };
      }
      const token = tokens[start] ?? "";
      const isUpper = typed[start] === token.toUpperCase();
      const dayOrMonth = /^(sat|sun|jan|day|mon|may)$/.test(token);
      if (!anchored && WORDY.has(token) && (dayOrMonth || !isUpper)) return null;
      const renamed = aliases.get(token);
      if (renamed) return { length: 1, iatas: [renamed], viaAlias: token.toUpperCase() };
      const code = token.toUpperCase();
      return token.length === 3 && byCode.has(code) ? { length: 1, iatas: [code] } : null;
    },
    suggest(fragment, limit = 6) {
      const text = normalize(fragment);
      if (text.length < 2) return [];
      const score = (airport: Airport) => {
        const city = normalize(airport.municipality);
        if (airport.iata.toLowerCase() === text || airport.aliases.toLowerCase().split(",").includes(text)) return 0;
        if (NICKNAMES[text]?.includes(airport.iata)) return 1;
        if (city.startsWith(text)) return 2;
        if (airport.iata.toLowerCase().startsWith(text)) return 3;
        if (` ${city}`.includes(` ${text}`) || ` ${normalize(airport.name)}`.includes(` ${text}`)) return 4;
        return 9;
      };
      return airports
        .map((airport) => ({ airport, score: score(airport) }))
        .filter((entry) => entry.score < 9)
        .sort((a, b) => a.score - b.score || busiestFirst(a.airport, b.airport))
        .slice(0, limit)
        .map((entry) => entry.airport);
    },
  };
}
