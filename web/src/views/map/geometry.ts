import { geoAlbersUsaTerritories } from "d3-composite-projections";
import { geoInterpolate, geoPath } from "d3-geo";
import { merge, mesh } from "topojson-client";
import type { GeometryCollection, Topology } from "topojson-specification";
import states from "us-atlas/states-10m.json";
import { inInset, type GeoPlace } from "./lines";

export type XY = [number, number];

/** The part of the projected plane that holds every state and territory. The map adds a line of box names below it. */
export const VIEW_BOX = { x: 20, y: 2, width: 920, height: 508 };

const projection = geoAlbersUsaTerritories().scale(1070).translate([480, 250]);
const topology = states as unknown as Topology<{ states: GeometryCollection }>;
const draw = geoPath(projection);

type States = Parameters<typeof merge>[1];
const landOf = (keep: (id: string) => boolean) =>
  draw(merge(topology, topology.objects.states.geometries.filter((shape) => keep(String(shape.id))) as States)) ?? "";
/** Census codes of the islands that are drawn only when a route goes there. */
const SAMOA = ["60"], GUAM = ["66", "69"]; // 69 is the Northern Mariana Islands, in the same box
export const LAND = landOf((id) => ![...SAMOA, ...GUAM].includes(id));
/** Borders between states only. The white land against the sky already draws the coast. */
export const STATE_LINES = draw(mesh(topology, topology.objects.states, (a, b) => a !== b)) ?? "";
export const project = (place: GeoPlace): XY | null => projection([place.lon, place.lat]) as XY | null;

export interface Inset {
  name: string;
  frame: string;
  /** Where the name goes: under the box, over it, or to its right where other boxes are above and below. */
  label: { at: "below" | "above" | "right"; x: number; y: number; anchor: "start" | "end" };
  /** Drawn only if a route goes to one of these regions. Boxes without it are always there. */
  only?: { regions: RegExp; land: string };
}
const frames = projection.getCompositionBorders().split(/(?=M)/).map((path) => {
  const numbers = path.match(/-?[\d.]+/g)!.map(Number);
  const [xs, ys] = [0, 1].map((side) => numbers.filter((_, i) => i % 2 === side)) as [number[], number[]];
  return { path, left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) };
});
/** The frame around a point, whatever order the library lists them in. */
function inset(name: string, point: XY, at: Inset["label"]["at"], anchor: "start" | "end" = "start", only?: Inset["only"]): Inset {
  const [x, y] = projection(point) as XY;
  const box = frames.find((frame) => x > frame.left && x < frame.right && y > frame.top && y < frame.bottom)!;
  const label = {
    below: { x: anchor === "end" ? box.right : box.left, y: box.bottom },
    above: { x: box.left, y: box.top },
    right: { x: box.right + 6, y: (box.top + box.bottom) / 2 },
  }[at];
  return { name, frame: box.path, label: { ...label, at, anchor }, only };
}
export const INSETS: Inset[] = [
  inset("Alaska", [-150, 64], "below"),
  inset("Hawaii", [-157, 20.8], "below"),
  inset("Puerto Rico and U.S. Virgin Islands", [-66.4, 18.2], "below", "end"),
  inset("Guam", [144.8, 13.5], "above", "start", { regions: /^(?:GU|MP)-/, land: landOf((id) => GUAM.includes(id)) }),
  inset("American Samoa", [-170.7, -14.3], "right", "start", { regions: /^AS-/, land: landOf((id) => SAMOA.includes(id)) }),
];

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

export type Box = [number, number, number, number];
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
