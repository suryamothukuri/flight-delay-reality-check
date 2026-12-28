import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { records } from "../exports/table";
import { LATE_COLORS, LATE_LABELS, lateColor } from "../lib/colors";
import { count, percent } from "../lib/format";
import { lateRate, sumCounts } from "../lib/rates";
import { DataTable } from "../ui/DataTable";
import { Segmented } from "../ui/Segmented";
import { useWidth } from "../ui/useWidth";
import { INSET_LINES, placeLabels, project, routePath, STATE_LINES, VIEW_BOX, type XY } from "./map/geometry";
import { groupBy } from "../lib/groupBy";

interface Mark {
  id: string;
  city: string;
  at: XY;
  r: number;
  n: number;
  rate: number | null;
  low: boolean;
  path: string | null;
  width: number;
}

type Sort = "busiest" | "latest";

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
        if (seen.has(key) || !to) return [];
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
          rate: item.delay_15_rate, low: false, path: null, width: 0,
        }] : [];
      });
    }
    const byDest = groupBy(records(route.carriers), (row) => row.dest_id);
    const rows = [...records(route.destinations)].sort((a, b) => b.n - a.n);
    const most = rows[0]?.n ?? 1;
    return rows.flatMap((row) => {
      const place = labels.get(row.dest_id);
      const at = place && project(place);
      if (!at) return [];
      const totals = sumCounts(byDest.get(row.dest_id) ?? []);
      const share = Math.sqrt(row.n / most);
      return [{
        id: row.iata, city: row.municipality, at, r: 1.8 + 3.4 * share, n: row.n, rate: lateRate(totals), low: totals.n < 30,
        path: routePath(hub, place), width: 0.6 + 4 * share,
      }];
    });
  }, [airports, labels, hub, route]);

  const placed = useMemo(() => {
    const sized = marks.map((mark) => ({ ...mark, r: mark.r * Math.sqrt(zoom) }));
    // The selected route is labeled first, and nothing may cover the origin's own label.
    sized.sort((a, b) => Number(b.id === dest?.iata) - Number(a.id === dest?.iata));
    const at = hub && project(hub);
    const [half, high] = [14 * zoom, 14 * zoom];
    const lift = 11 * Math.sqrt(zoom);
    return placeLabels(sized, 12 * zoom, Math.round((hub ? 26 : 50) / zoom), at ? [[at[0] - half, at[1] - lift - high, at[0] + half, at[1] + 6]] : []);
  }, [marks, hub, dest, zoom]);
  const radius = (mark: Mark) => mark.r * Math.sqrt(zoom);
  const type = { fontSize: 12 * zoom, strokeWidth: 3 * zoom };
  const strong = { fontSize: 14 * zoom, strokeWidth: 3 * zoom };
  const focus = marks.find((mark) => mark.id === (hover ?? dest?.iata));
  const shown = [...marks]
    .filter((mark) => sort === "busiest" || !mark.low)
    .sort((a, b) => (sort === "busiest" ? b.n - a.n : (b.rate ?? 0) - (a.rate ?? 0)));
  const choose = (id: string) => go(hub ? { dest: id } : { origin: id, dest: null });
  const hubAt = hub && project(hub);
  const summary = hub
    ? `Map of ${marks.length} nonstop routes from ${hub.iata}. Line width shows flights, color shows the share arriving 15+ minutes late.`
    : "Map of the 50 busiest U.S. airports. Dot size shows departures, color shows the share of departures arriving 15+ minutes late.";

  return (
    <div className="map-view">
      <div className="map" ref={ref}>
        <svg
          viewBox={`${VIEW_BOX.x} ${VIEW_BOX.y} ${VIEW_BOX.width} ${VIEW_BOX.height}`}
          role="img"
          aria-label={summary}
          onPointerLeave={() => setHover(null)}
        >
          <path d={STATE_LINES} className="land" />
          <path d={INSET_LINES} className="inset" />
          {!hub && <path d={network} className="network" />}
          {[...marks].reverse().map((mark) => mark.path && (
            <g key={mark.id} className={focus && focus !== mark ? "arc dim" : "arc"} onPointerEnter={() => setHover(mark.id)} onClick={() => choose(mark.id)}>
              <path d={mark.path} className="hit" />
              <path
                d={mark.path}
                stroke={mark.low ? "var(--control)" : lateColor(mark.rate)}
                strokeWidth={focus === mark ? mark.width + 1.5 : mark.width}
                strokeDasharray={mark.low ? "2 3" : undefined}
              />
            </g>
          ))}
          {marks.map((mark) => (
            <g key={mark.id} className={focus && focus !== mark && hub ? "dot-mark dim" : "dot-mark"} onPointerEnter={() => setHover(mark.id)} onClick={() => choose(mark.id)}>
              <circle cx={mark.at[0]} cy={mark.at[1]} r={Math.max(radius(mark), 8 * zoom)} className="hit" />
              <circle cx={mark.at[0]} cy={mark.at[1]} r={focus === mark ? radius(mark) + 1.5 : radius(mark)} fill={mark.low ? "var(--control)" : lateColor(mark.rate)} />
            </g>
          ))}
          {hubAt && <circle cx={hubAt[0]} cy={hubAt[1]} r={6 * Math.sqrt(zoom)} className="hub-dot" />}
          {placed.map((label) => (
            <text key={label.id} style={type} x={label.x} y={label.y} textAnchor={label.anchor} className={focus && hub && focus.id !== label.id ? "code-label dim" : "code-label"}>
              {label.id}
            </text>
          ))}
          {hubAt && hub && <text x={hubAt[0]} y={hubAt[1] - 11 * Math.sqrt(zoom)} style={strong} textAnchor="middle" className="code-label strong">{hub.iata}</text>}
          {focus && !placed.some((label) => label.id === focus.id) && (
            <text x={focus.at[0]} y={focus.at[1] - radius(focus) - 5} style={strong} textAnchor="middle" className="code-label strong">{focus.id}</text>
          )}
        </svg>
        <div className="map-foot">
          <ul className="legend" aria-label="Share of flights 15+ minutes late">
            {LATE_COLORS.map((color, i) => <li key={color}><i style={{ background: color }} aria-hidden="true" />{LATE_LABELS[i]}</li>)}
          </ul>
          <p aria-live="polite">
            {focus ? (
              <><b className="mono">{hub ? `${hub.iata}–${focus.id}` : focus.id}</b> {focus.city}, <b className="mono">{percent(focus.rate)}</b> late, {count(focus.n)} flights</>
            ) : hub ? "Pick a route to see it in full." : "Pick an airport to see its routes."}
          </p>
        </div>
      </div>
      <aside className="map-list">
        <Segmented
          label="Order"
          options={[{ value: "busiest", label: "Busiest" }, { value: "latest", label: "Most often late" }]}
          value={sort}
          onChange={setSort}
        />
        <ol>
          {shown.map((mark) => (
            <li key={mark.id}>
              <button
                type="button"
                aria-pressed={hub ? mark.id === dest?.iata : false}
                onClick={() => choose(mark.id)}
                onPointerEnter={() => setHover(mark.id)}
                onPointerLeave={() => setHover(null)}
              >
                <b className="mono">{mark.id}</b>
                <span>{mark.city}</span>
                <i style={{ background: mark.low ? "var(--control)" : lateColor(mark.rate) }} aria-hidden="true" />
                <span className="mono">{percent(mark.rate)}</span>
              </button>
            </li>
          ))}
        </ol>
        {sort === "latest" && hub && <p className="note">Routes under 30 flights are left out.</p>}
      </aside>
      <DataTable
        caption={hub ? `Nonstop routes from ${hub.iata}` : "The 50 busiest airports"}
        columns={["Airport", "City", "Flights", "15+ min late"]}
        rows={marks.map((mark) => ({ key: mark.id, cells: [mark.id, mark.city, count(mark.n), percent(mark.rate)], onSelect: () => choose(mark.id) }))}
      />
    </div>
  );
}
