import { scaleLinear } from "@visx/scale";
import { percent } from "../lib/format";
import { useWidth } from "./useWidth";

export interface Slope {
  id: string;
  name: string;
  left: number;
  right: number;
  /** Drawn bright, over the others. */
  strong: boolean;
}

interface Props {
  slopes: Slope[];
  leftTitle: string;
  rightTitle: string;
  summary: string;
  onSelect(id: string): void;
}

/** Moves labels apart so that none overlap, keeping their order. */
function spread(items: { id: string; y: number }[], gap: number, low: number, high: number): Map<string, number> {
  const sorted = [...items].sort((a, b) => a.y - b.y);
  // Each crowded group is centered on its dots, so no label drifts further than it must.
  const groups: { ids: string[]; middle: number }[] = [];
  const top = (group: (typeof groups)[0]) =>
    Math.min(Math.max(group.middle - ((group.ids.length - 1) * gap) / 2, low), high - (group.ids.length - 1) * gap);
  for (const item of sorted) {
    let group = { ids: [item.id], middle: item.y };
    for (let above = groups.at(-1); above && top(above) + above.ids.length * gap > top(group); above = groups.at(-1)) {
      groups.pop();
      const size = above.ids.length + group.ids.length;
      group = { ids: [...above.ids, ...group.ids], middle: (above.middle * above.ids.length + group.middle * group.ids.length) / size };
    }
    groups.push(group);
  }
  return new Map(groups.flatMap((group) => group.ids.map((id, i) => [id, top(group) + i * gap] as const)));
}

/** Two real late rates per airline, joined by a line. Lines that cross are changes in rank. */
export function SlopeChart({ slopes, leftTitle, rightTitle, summary, onSelect }: Props) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const narrow = width < 560;
  const height = Math.max(260, slopes.length * 38 + 130);
  // Room for the longest label, its rate and the leader line, so "AS+HA 20.5%" is never cut off.
  const longest = Math.max(...slopes.map((slope) => (narrow ? slope.id : slope.name).length));
  const label = longest * (narrow ? 11 : 9.2) + 78;
  const title = narrow ? 0 : Math.max(leftTitle.length, rightTitle.length) * 9.5;
  const pad = { x: Math.ceil(Math.max(label, title)), top: 58, bottom: 30 };
  const all = slopes.flatMap((slope) => [slope.left, slope.right]);
  const [min, max] = [Math.min(...all), Math.max(...all)];
  const y = scaleLinear({ domain: [min, max === min ? min + 0.01 : max], range: [pad.top + 14, height - pad.bottom - 14] });
  const [x1, x2] = [pad.x, width - pad.x];
  const place = (side: "left" | "right") =>
    spread(slopes.map((slope) => ({ id: slope.id, y: y(slope[side]) })), 22, pad.top, height - pad.bottom);
  const [left, right] = [place("left"), place("right")];
  const name = (slope: Slope) => (narrow ? slope.id : slope.name);
  return (
    <div className="slope" ref={ref}>
      <svg width={width} height={height} role="img" aria-label={summary}>
        <text x={narrow ? 0 : x1} y={18} textAnchor={narrow ? "start" : "end"} className="slope-title">{leftTitle}</text>
        <text x={narrow ? width : x2} y={18} textAnchor={narrow ? "end" : "start"} className="slope-title">{rightTitle}</text>
        <text x={width / 2} y={pad.top - 12} textAnchor="middle" className="slope-way">Less often late</text>
        <text x={width / 2} y={height - 8} textAnchor="middle" className="slope-way">More often late</text>
        <line x1={x1} x2={x1} y1={pad.top} y2={height - pad.bottom} className="slope-axis" />
        <line x1={x2} x2={x2} y1={pad.top} y2={height - pad.bottom} className="slope-axis" />
        {[...slopes].sort((a, b) => Number(a.strong) - Number(b.strong)).map((slope) => (
          <g key={slope.id} className={slope.strong ? "slope-line strong" : "slope-line"} onClick={() => onSelect(slope.id)}>
            <line className="leader" x1={x1 - 20} x2={x1} y1={left.get(slope.id)} y2={y(slope.left)} />
            <line className="leader" x1={x2} x2={x2 + 20} y1={y(slope.right)} y2={right.get(slope.id)} />
            <line className="rate" x1={x1} x2={x2} y1={y(slope.left)} y2={y(slope.right)} />
            <circle cx={x1} cy={y(slope.left)} r={4.5} className="open" />
            <circle cx={x2} cy={y(slope.right)} r={4.5} />
            <text x={x1 - 25} y={left.get(slope.id)! + 4} textAnchor="end">{name(slope)} <tspan className="mono">{percent(slope.left)}</tspan></text>
            <text x={x2 + 25} y={right.get(slope.id)! + 4}><tspan className="mono">{percent(slope.right)}</tspan> {name(slope)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
