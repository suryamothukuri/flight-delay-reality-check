import { scaleLinear } from "@visx/scale";
import { LinePath } from "@visx/shape";
import type { MonthPoint } from "../exports/types";
import { percent } from "../lib/format";
import { shortMonth } from "../lib/time";

/** Monthly late rate. Months under 30 flights are hollow dots. */
export function Sparkline({ points }: { points: MonthPoint[] }) {
  const usable = points.filter((point) => point.delay_15_rate !== null);
  if (usable.length < 2) return <p className="note">Not enough months to draw a trend.</p>;
  const [width, height] = [420, 110];
  const months = points.map((point) => point.year_month);
  const max = Math.max(...usable.map((point) => point.delay_15_rate!));
  const x = scaleLinear({ domain: [0, months.length - 1], range: [6, width - 6] });
  const y = scaleLinear({ domain: [0, max * 1.1 || 1], range: [height - 20, 8] });
  const at = (point: MonthPoint) => x(months.indexOf(point.year_month));
  const high = usable.reduce((a, b) => (b.delay_15_rate! > a.delay_15_rate! ? b : a));
  const low = usable.reduce((a, b) => (b.delay_15_rate! < a.delay_15_rate! ? b : a));
  const january = months.indexOf("2026-01");
  const label = `Late rate by month, ${shortMonth(months[0]!)} to ${shortMonth(months.at(-1)!)}. Highest ${percent(high.delay_15_rate)} in ${shortMonth(high.year_month)}, lowest ${percent(low.delay_15_rate)} in ${shortMonth(low.year_month)}.`;
  return (
    <figure className="sparkline">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}>
        <line x1={0} x2={width} y1={y(0)} y2={y(0)} className="axis" />
        {january > 0 && <line x1={x(january)} x2={x(january)} y1={4} y2={y(0)} className="grid" />}
        <LinePath data={usable} x={at} y={(point) => y(point.delay_15_rate!)} className="line-main" />
        {usable.map((point) => (
          <circle
            key={point.year_month}
            cx={at(point)}
            cy={y(point.delay_15_rate!)}
            r={point === high || point === low || point.low_sample ? 3.5 : 0}
            className={point.low_sample ? "dot hollow" : "dot"}
          />
        ))}
        <text x={0} y={height - 4}>{shortMonth(months[0]!)}</text>
        {january > 0 && <text x={x(january)} y={height - 4} textAnchor="middle">Jan 2026</text>}
        <text x={width} y={height - 4} textAnchor="end">{shortMonth(months.at(-1)!)}</text>
      </svg>
      <figcaption>
        Highest <b className="mono">{percent(high.delay_15_rate)}</b> in {shortMonth(high.year_month)}, lowest{" "}
        <b className="mono">{percent(low.delay_15_rate)}</b> in {shortMonth(low.year_month)}
      </figcaption>
    </figure>
  );
}
