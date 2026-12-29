export interface GeoPlace {
  lat: number;
  lon: number;
  region: string;
}

/** Alaska, Hawaii and the territories are drawn in insets, moved and rescaled. */
export const inInset = (region: string) => /^US-(AK|HI)$/.test(region) || !region.startsWith("US-");

/** Starting airports inside a moved box. Every route of theirs would lose its line, so they keep them all. */
const KEEPS_LINES = ["HNL", "SJU"];
/** Lines to the moved boxes would point the wrong way and cross the mainland. `start` is the airport the map is about, if any. */
export const drawsLine = (from: GeoPlace, to: GeoPlace, start?: string) =>
  (start !== undefined && KEEPS_LINES.includes(start)) || (!inInset(from.region) && !inInset(to.region));
