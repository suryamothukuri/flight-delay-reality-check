import "./map.css";
import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { records } from "../exports/table";
import { isPale, LATE_COLORS, LATE_LABELS, lateColor } from "../lib/colors";
import { count, percent } from "../lib/format";
import { lateRate, sumCounts } from "../lib/rates";
import { DataTable } from "../ui/DataTable";
import { Figure } from "../ui/Figure";
import { Segmented } from "../ui/Segmented";
import { useWidth } from "../ui/useWidth";
import { cityOf } from "../query/places";
import { INSETS, LAND, placeLabels, project, routePath, STATE_LINES, VIEW_BOX, type Box, type Inset, type XY } from "./map/geometry";
import { drawsLine } from "./map/lines";
import { groupBy } from "../lib/groupBy";

interface Mark {
  id: string;
  city: string;
  at: XY;
  r: number;
  n: number;
  rate: number | null;
  low: boolean;
  /** Null for routes to or from a moved box, which show only their dot. */
  path: string | null;
  /** Line width in screen pixels, so routes stay visible on a phone. */
  width: number;
  /** One of the 15 busiest routes. The others are drawn fainter. */
  main: boolean;
}

const LIST_ROWS = 10;

type Sort = "busiest" | "latest";

/** Where a box's name is written, and the room it takes, at one text size. */
function insetLabel({ name, label }: Inset, size: number): { x: number; y: number; box: Box } {
  const y = label.y + { below: size * 1.2, above: -size * 0.45, right: size * 0.35 }[label.at];
  const long = (name.length * 0.6 + 0.6) * size;
  const left = label.anchor === "end" ? label.x - long : label.x;
  return { x: label.x, y, box: [left, y - size, left + long, y + size * 0.3] };
}

/** Hubs across the country, or every route out of the selected hub. */
export default function MapView({ airports, hub, route, dest, go }: ViewProps) {
  const [hover, setHover] = useState<string | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>(1040);
  // The drawing shrinks with the screen, so labels and dots grow to stay readable.
  const zoom = Math.min(2.4, Math.max(1, 880 / width));
  const [sort, setSort] = useState<Sort>("busiest");
  const labels = useMemo(() => new Map(records(airports.airport_labels).map((row) => [row.airport_id, row])), [airports]);

  const network = useMemo(() => {
    const seen = new Set<string>();
    return airports.airports.flatMap((from) =>
      from.top_dest_ids.flatMap((id) => {
        const key = [from.airport_id, id].sort().join("-");
        const to = labels.get(id);
        if (seen.has(key) || !to || !drawsLine(from, to)) return [];
        seen.add(key);
        return routePath(from, to) ?? [];
      }),
    ).join("");
  }, [airports, labels]);

  const marks: Mark[] = useMemo(() => {
    if (!hub || !route) {
      const most = airports.airports[0]!.departures_n;
      return airports.airports.flatMap((item) => {
        const at = project(item);
        return at ? [{
          id: item.iata, city: item.municipality, at, r: 3 + 8 * Math.sqrt(item.departures_n / most), n: item.departures_n,
          rate: item.delay_15_rate, low: false, path: null, width: 0, main: true,
        }] : [];
      });
    }
    const byDest = groupBy(records(route.carriers), (row) => row.dest_id);
    const rows = [...records(route.destinations)].sort((a, b) => b.n - a.n);
    const most = rows[0]?.n ?? 1;
    return rows.flatMap((row, i) => {
      const place = labels.get(row.dest_id);
      const at = place && project(place);
      if (!at) return [];
      const totals = sumCounts(byDest.get(row.dest_id) ?? []);
      const share = Math.sqrt(row.n / most);
      return [{
        id: row.iata, city: cityOf(row), at, r: 1.8 + 3.4 * share, n: row.n, rate: lateRate(totals), low: totals.n < 30,
        path: drawsLine(hub, place, hub.iata) ? routePath(hub, place) : null, width: 1 + 3 * share, main: i < 15,
      }];
    });
  }, [airports, labels, hub, route]);

  const insets = useMemo(() => {
    const regions = hub && route ? records(route.destinations).map((row) => labels.get(row.dest_id)?.region ?? "") : [];
    return INSETS.filter(({ only }) => !only || regions.some((region) => only.regions.test(region)));
  }, [labels, hub, route]);

  const placed = useMemo(() => {
    const sized = marks.map((mark) => ({ ...mark, r: mark.r * Math.sqrt(zoom) }));
    // The selected route is labeled first, and nothing may cover the origin's own label.
    sized.sort((a, b) => Number(b.id === dest?.iata) - Number(a.id === dest?.iata));
    const at = hub && project(hub);
    const half = 17 * zoom;
    const lift = 6 * Math.sqrt(zoom) + 22 * zoom;
    return placeLabels(sized, 12 * zoom, Math.round((hub ? 26 : 50) / zoom), [
      ...insets.map((inset) => insetLabel(inset, 12 * zoom).box),
      ...(at ? [[at[0] - half, at[1] - lift, at[0] + half, at[1] + 6] as Box] : []),
    ]);
  }, [marks, insets, hub, dest, zoom]);
  const radius = (mark: Mark) => mark.r * Math.sqrt(zoom);
  const type = { fontSize: 12 * zoom, strokeWidth: 3 * zoom };
  const focus = marks.find((mark) => mark.id === (hover ?? dest?.iata));
  const shown = [...marks]
    .filter((mark) => sort === "busiest" || !mark.low || mark.id === dest?.iata)
    // The route searched for comes first, wherever it ranks.
    .sort((a, b) => Number(b.id === dest?.iata) - Number(a.id === dest?.iata) || (sort === "busiest" ? b.n - a.n : (b.rate ?? 0) - (a.rate ?? 0)));
  const choose = (id: string) => go(hub ? { dest: id } : { origin: id, dest: null });
  const hubAt = hub && project(hub);
  const lines = marks.filter((mark) => mark.path).length;
  const summary = hub
    ? `Map of ${marks.length} nonstop routes from ${hub.iata}. ${lines ? "Line width" : "Dot size"} shows flights, color shows the share arriving 15+ minutes late.`
    : "Map of the 50 busiest U.S. airports. Dot size shows departures, color shows the share of departures arriving 15+ minutes late.";

  // The list bars start at 0% and end at the highest rate that has enough flights behind it.
  const top = Math.max(...marks.map((mark) => (mark.low ? 0 : (mark.rate ?? 0))), 0.01);
  const lead = focus ?? (hub ? null : shown[0]);
  const headline = lead
    ? { rate: lead.rate, n: lead.n, low: lead.low, of: hub ? `${hub.iata} to ${lead.id} flights` : `flights from ${lead.city} (${lead.id})` }
    : hub && route && { rate: lateRate(sumCounts(records(route.carriers))), n: hub.departures_n, low: false, of: `flights from ${hub.municipality}` };
  const pill = (id: string, x: number, y: number) => {
    const [w, h] = [31 * zoom, 18 * zoom];
    return (
      <g key={`pill-${id}`} className="pill">
        <rect x={x - w / 2} y={y - h / 2} width={w} height={h} rx={6 * zoom} />
        <text x={x} y={y + 4.4 * zoom} textAnchor="middle" style={{ fontSize: 12 * zoom }}>{id}</text>
      </g>
    );
  };
  const focusLabel = focus && placed.find((label) => label.id === focus.id);
  const focusPill = () => {
    if (!focus) return null;
    const half = 15.5 * zoom;
    if (!focusLabel) return pill(focus.id, focus.at[0], focus.at[1] - radius(focus) - 13 * zoom);
    const x = focusLabel.anchor === "start" ? focusLabel.x + half : focusLabel.anchor === "end" ? focusLabel.x - half : focusLabel.x;
    return pill(focus.id, x, focusLabel.y - 4.4 * zoom);
  };
  const arc = (mark: Mark) => {
    const picked = focus === mark;
    const color = mark.low ? "var(--control)" : lateColor(mark.rate);
    // The paler colors fade into white land and blue sky, so a thin navy edge holds them.
    const pale = !mark.low && mark.rate !== null && isPale(mark.rate);
    const width = picked ? mark.width + 1.5 : mark.width;
    const kind = ["arc", picked && "picked", focus && !picked && "dim", !mark.main && !picked && "minor"].filter(Boolean).join(" ");
    return mark.path && (
      <g key={mark.id} className={kind} onPointerEnter={() => setHover(mark.id)} onClick={() => choose(mark.id)}>
        <path d={mark.path} className="hit" />
        {picked && <path d={mark.path} className="casing" strokeWidth={width + 8} />}
        {pale && <path d={mark.path} className="edge" strokeWidth={width + 1.4} />}
        <path d={mark.path} stroke={color} strokeWidth={width} strokeDasharray={mark.low ? "3 4" : undefined} />
      </g>
    );
  };

  return (
    <div className="map-view">
      <h2>{hub ? `Where delays hit from ${hub.municipality}` : "Where delays hit across the country"}</h2>
      <div className="map" ref={ref}>
        <svg
          viewBox={`${VIEW_BOX.x} ${VIEW_BOX.y} ${VIEW_BOX.width} ${VIEW_BOX.height + 18 * zoom - 9}`}
          role="img"
          aria-label={summary}
          onPointerLeave={() => setHover(null)}
        >
          <path d={LAND} className="land" />
          <path d={STATE_LINES} className="states" />
          {insets.map(({ name, only }) => only && <path key={name} d={only.land} className="land" />)}
          <path d={insets.map((inset) => inset.frame).join("")} className="inset" />
          {!hub && <path d={network} className="network" />}
          {[...marks].reverse().filter((mark) => mark !== focus).map(arc)}
          {focus && arc(focus)}
          {marks.map((mark) => (
            <g key={mark.id} className={focus && focus !== mark && hub ? "dot-mark dim" : "dot-mark"} onPointerEnter={() => setHover(mark.id)} onClick={() => choose(mark.id)}>
              <circle cx={mark.at[0]} cy={mark.at[1]} r={Math.max(radius(mark), 8 * zoom)} className="hit" />
              <circle cx={mark.at[0]} cy={mark.at[1]} r={focus === mark ? radius(mark) + 1.5 : radius(mark)} fill={mark.low ? "var(--control)" : lateColor(mark.rate)} />
            </g>
          ))}
          {hubAt && <circle cx={hubAt[0]} cy={hubAt[1]} r={6 * Math.sqrt(zoom)} className="hub-dot" />}
          {placed.map((label) => label.id !== focus?.id && (
            <text key={label.id} style={type} x={label.x} y={label.y} textAnchor={label.anchor} className={focus && hub ? "code-label dim" : "code-label"}>
              {label.id}
            </text>
          ))}
          {insets.map((inset) => {
            const { x, y } = insetLabel(inset, 12 * zoom);
            return <text key={inset.name} x={x} y={y} textAnchor={inset.label.anchor} style={type} className="inset-label">{inset.name}</text>;
          })}
          {hubAt && hub && pill(hub.iata, hubAt[0], hubAt[1] - 6 * Math.sqrt(zoom) - 12 * zoom)}
          {focusPill()}
        </svg>
        <p className="map-caption">Alaska, Hawaii and the islands are moved and not to scale.</p>
        <ul className="legend" aria-label="Share of flights 15+ minutes late">
          {LATE_COLORS.map((color, i) => <li key={color}><i style={{ background: color }} aria-hidden="true" />{LATE_LABELS[i]}</li>)}
          {marks.some((mark) => mark.low) && <li><i className="few" aria-hidden="true" />under 30 flights</li>}
        </ul>
        {hub && marks.some((mark) => mark.path && !mark.main) && <p className="note">Fainter lines are routes outside the 15 busiest.</p>}
      </div>
      <aside className="map-list card">
        {headline && (
          <p className="map-headline" aria-live="polite">
            <Figure text={percent(headline.rate)} />
            <span>of {headline.of} land 15+ minutes late</span>{" "}
            <small>{count(headline.n)} {headline.n === 1 ? "flight" : "flights"}{headline.low && ", too few to trust"}</small>
          </p>
        )}
        <Segmented
          label="Order"
          options={[{ value: "busiest", label: "Busiest" }, { value: "latest", label: "Most often late" }]}
          value={sort}
          onChange={setSort}
        />
        {/* A new list starts at its first row. Without the key, the browser follows an airport from the old list down the new one. */}
        <ol key={`${hub && route ? hub.iata : "all"} ${dest?.iata} ${sort}`}>
          {shown.map((mark) => (
            <li key={mark.id} className={mark.id === dest?.iata ? "yours" : undefined}>
              <button
                type="button"
                aria-pressed={hub ? mark.id === dest?.iata : false}
                onClick={() => choose(mark.id)}
                onPointerEnter={() => setHover(mark.id)}
                onPointerLeave={() => setHover(null)}
              >
                <b className="mono">{mark.id}</b>
                <span>{mark.city}{mark.id === dest?.iata && <small>Your route</small>}</span>
                <span className="mini" aria-hidden="true">
                  {!mark.low && <i style={{ width: `${((mark.rate ?? 0) / top) * 100}%`, background: lateColor(mark.rate) }} />}
                </span>
                <span className="mono">{percent(mark.rate)}</span>
              </button>
            </li>
          ))}
        </ol>
        <p className="note">
          {shown.length > LIST_ROWS && `Scroll for all ${shown.length}. `}{dest && "Your route is listed first. "}Bars start at 0%.
          {hub && (sort === "latest" ? " Routes under 30 flights are left out." : marks.some((mark) => mark.low) && " Routes under 30 flights have no bar.")}
        </p>
      </aside>
      <DataTable
        caption={hub ? `Nonstop routes from ${hub.iata}` : "The 50 busiest airports"}
        columns={["Airport", "City", "Flights", "15+ min late"]}
        rows={marks.map((mark) => ({ key: mark.id, cells: [mark.id, mark.city, count(mark.n), percent(mark.rate)], onSelect: () => choose(mark.id) }))}
      />
    </div>
  );
}
