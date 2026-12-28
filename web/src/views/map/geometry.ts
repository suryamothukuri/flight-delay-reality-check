import { geoAlbersUsaTerritories } from "d3-composite-projections";
import { geoInterpolate, geoPath } from "d3-geo";
import { merge, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import states from "us-atlas/states-10m.json";

/** The part of the projected plane that holds every state and territory. */
export const VIEW_BOX = { x: 20, y: 2, width: 920, height: 508 };

const projection = geoAlbersUsaTerritories().scale(1070).translate([480, 250]);
const topology = states as unknown as Topology<{ states: GeometryCollection }>;
const draw = geoPath(projection);

type States = Parameters<typeof merge>[1];
export const LAND = draw(merge(topology, topology.objects.states.geometries as States)) ?? "";
/** Borders between states only. The white land against the sky already draws the coast. */
export const STATE_LINES = draw(mesh(topology, topology.objects.states, (a, b) => a !== b)) ?? "";
/** One closed frame around each of Alaska, Hawaii, Puerto Rico, Guam and American Samoa. */
export const INSET_FRAMES = projection.getCompositionBorders();

export interface GeoPlace {
  lat: number;
  lon: number;
  region: string;
}
export type XY = [number, number];

export const project = (place: GeoPlace): XY | null => projection([place.lon, place.lat]) as XY | null;

/** Alaska, Hawaii and the territories are drawn in insets, moved and rescaled. */
const inInset = (region: string) => /^US-(AK|HI)$/.test(region) || !region.startsWith("US-");

/** A great circle within the lower 48; elsewhere a screen-space curve, since insets are not true positions. */
export function routePath(from: GeoPlace, to: GeoPlace): string | null {
  const [a, b] = [project(from), project(to)];
  if (!a || !b) return null;
  if (!inInset(from.region) && !inInset(to.region)) {
    const along = geoInterpolate([from.lon, from.lat], [to.lon, to.lat]);
    const points = Array.from({ length: 25 }, (_, i) => projection(along(i / 24)) as XY | null);
    if (points.every((point) => point !== null)) return `M${points.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("L")}`;
  }
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  // Bend every curve upward, by a sixth of its length.
  const side = dx >= 0 ? 1 : -1;
  const control = [(a[0] + b[0]) / 2 + (side * dy) / 6, (a[1] + b[1]) / 2 - (side * dx) / 6];
  return `M${a[0].toFixed(1)},${a[1].toFixed(1)}Q${control[0]!.toFixed(1)},${control[1]!.toFixed(1)} ${b[0].toFixed(1)},${b[1].toFixed(1)}`;
}

export interface Label {
  id: string;
  x: number;
  y: number;
  anchor: "start" | "end" | "middle";
}

type Box = [number, number, number, number];
const apart = (a: Box, b: Box) => a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3];

/** Places labels in priority order around their dots, skipping any that would overlap. */
export function placeLabels(marks: { id: string; at: XY; r: number }[], size: number, limit: number, taken: Box[] = []): Label[] {
  const boxes: Box[] = marks.slice(0, limit * 2).map(({ at, r }) => [at[0] - r, at[1] - r, at[0] + r, at[1] + r]);
  const labels: Label[] = [];
  const [w, h] = [size * 1.95, size];
  for (const [index, { id, at, r }] of marks.entries()) {
    if (labels.length >= limit) break;
    const gap = r + 3;
    const options: [Label, Box][] = [
      [{ id, x: at[0] + gap, y: at[1] + h * 0.35, anchor: "start" }, [at[0] + gap, at[1] - h / 2, at[0] + gap + w, at[1] + h / 2]],
      [{ id, x: at[0] - gap, y: at[1] + h * 0.35, anchor: "end" }, [at[0] - gap - w, at[1] - h / 2, at[0] - gap, at[1] + h / 2]],
      [{ id, x: at[0], y: at[1] - gap, anchor: "middle" }, [at[0] - w / 2, at[1] - gap - h, at[0] + w / 2, at[1] - gap]],
      [{ id, x: at[0], y: at[1] + gap + h * 0.8, anchor: "middle" }, [at[0] - w / 2, at[1] + gap, at[0] + w / 2, at[1] + gap + h]],
    ];
    const free = options.find(([, box]) =>
      box[0] > VIEW_BOX.x && box[2] < VIEW_BOX.x + VIEW_BOX.width &&
      taken.every((other) => apart(box, other)) &&
      boxes.every((other, i) => i === index || apart(box, other)),
    );
    if (!free) continue;
    labels.push(free[0]);
    boxes.push(free[1]);
  }
  return labels;
}
