import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { records } from "../exports/table";
import type { HeatCell } from "../exports/types";
import { LATE_COLORS, LATE_LABELS, lateTier } from "../lib/colors";
import { count, percent } from "../lib/format";
import { hourLabel, WEEKDAYS, WINDOWS } from "../lib/time";
import { Canvas, CHART_TEXT, TOOLTIP } from "../ui/Canvas";
import { DataTable } from "../ui/DataTable";
import { Segmented } from "../ui/Segmented";
import { useWidth } from "../ui/useWidth";

type Metric = "delay_15_rate" | "severe_3hr_cancel_rate" | "cancel_rate";
const METRICS: { value: Metric; label: string }[] = [
  { value: "delay_15_rate", label: "15+ min late" },
  { value: "severe_3hr_cancel_rate", label: "3+ hours late or canceled" },
  { value: "cancel_rate", label: "Canceled" },
];
/** Steps of the disruption color, from the chart ground up to full strength. */
const SEVERE_BREAKS = [0.01, 0.02, 0.04, 0.08];
const SEVERE_COLORS = ["#45302F", "#6F3C36", "#99483F", "#C45548", "#EF6351"];
const SEVERE_LABELS = ["under 1%", "1–2%", "2–4%", "4–8%", "8% or more"];

const look = (metric: Metric, rate: number) => {
  if (metric === "delay_15_rate") {
    const tier = lateTier(rate);
    return { fill: LATE_COLORS[tier]!, text: tier < 2 ? "#FFFFFF" : CHART_TEXT.ground };
  }
  const tier = SEVERE_BREAKS.filter((limit) => rate >= limit).length;
  return { fill: SEVERE_COLORS[tier]!, text: tier < 4 ? "#FFFFFF" : CHART_TEXT.ground };
};

/** Hatching for cells with fewer than 30 flights. */
function hatch(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 8;
  const context = canvas.getContext("2d")!;
  context.fillStyle = CHART_TEXT.ground;
  context.fillRect(0, 0, 8, 8);
  context.strokeStyle = CHART_TEXT.line;
  context.lineWidth = 1.5;
  context.beginPath();
  for (const shift of [-8, 0, 8]) {
    context.moveTo(shift, 8);
    context.lineTo(shift + 8, 0);
  }
  context.stroke();
  return canvas;
}

interface RenderApi {
  value(index: number): number;
  coord(value: [number, number]): [number, number];
  size(value: [number, number]): [number, number];
}

/** The day starts at 5 AM, like the export's departure windows. */
const DAY = Array.from({ length: 24 }, (_, i) => (i + 5) % 24);

export default function TimingView({ hub, route, dest, open, go }: ViewProps) {
  const [metric, setMetric] = useState<Metric>("delay_15_rate");
  const [ref, width] = useWidth<HTMLDivElement>();
  const tall = !dest && width < 640; // 24 columns do not fit a phone, so hours become rows
  // Hours when nothing is scheduled at this airport get no column.
  const hours = useMemo(() => {
    const used = new Set(route ? records(route.origin_heatmap).map((row) => row.hour) : []);
    return DAY.filter((hour) => used.has(hour));
  }, [route]);
  const cells = useMemo(() => {
    if (!route) return [];
    if (dest) {
      return records(route.heatmap)
        .filter((row) => row.dest_id === dest.dest_id)
        .map((row) => ({ cell: row as HeatCell, slot: WINDOWS.findIndex((item) => item.id === row.dep_window) }));
    }
    return records(route.origin_heatmap).map((row) => ({ cell: row as HeatCell, slot: hours.indexOf(row.hour) }));
  }, [route, dest, hours]);
  const slots = useMemo(() => (dest ? WINDOWS.map((item) => item.hours) : hours.map(hourLabel)), [dest, hours]);
  const title = (index: number) => {
    const { cell, slot } = cells[index]!;
    return `${WEEKDAYS[cell.weekday - 1]}, ${slots[slot]}`;
  };

  const option = useMemo(() => {
    const pattern = hatch();
    const days = WEEKDAYS.map((day) => day.slice(0, 3));
    const axis = (data: string[], isSlots: boolean, vertical: boolean) => ({
      type: "category" as const,
      data,
      inverse: vertical,
      position: vertical ? undefined : ("top" as const),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: CHART_TEXT.muted, fontFamily: CHART_TEXT.sans, fontSize: 13,
        interval: isSlots && !dest && !vertical ? (index: number) => index % (width < 1000 ? 3 : 2) === 1 : 0,
      },
    });
    return {
      animation: false,
      grid: { left: tall ? 58 : 48, right: 4, top: 32, bottom: 4 },
      xAxis: tall ? axis(days, false, false) : axis(slots, true, false),
      yAxis: tall ? axis(slots, true, true) : axis(days, false, true),
      tooltip: {
        ...TOOLTIP,
        formatter: ({ dataIndex }: { dataIndex: number }) => {
          const { cell } = cells[dataIndex]!;
          const line = (name: string, value: string) =>
            `<div style="display:flex;justify-content:space-between;gap:24px"><span>${name}</span><b style="font-family:${CHART_TEXT.mono}">${value}</b></div>`;
          return (
            `<b>${title(dataIndex)}</b>${line("Flights", count(cell.n))}` +
            METRICS.map((item) => line(item.label, percent(cell[item.value]))).join("") +
            (cell.low_sample ? "<div>Under 30 flights, mostly noise</div>" : "")
          );
        },
      },
      series: [{
        type: "custom",
        encode: { x: 0, y: 1 },
        data: cells.map(({ cell, slot }) => (tall ? [cell.weekday - 1, slot, cell[metric] ?? 0] : [slot, cell.weekday - 1, cell[metric] ?? 0])),
        renderItem: ({ dataIndex }: { dataIndex: number }, api: RenderApi) => {
          const { cell } = cells[dataIndex]!;
          const [cx, cy] = api.coord([api.value(0), api.value(1)]);
          const [w, h] = api.size([1, 1]);
          const style = look(metric, cell[metric] ?? 0);
          const children: object[] = [{
            type: "rect",
            shape: { x: cx - w / 2 + 1, y: cy - h / 2 + 1, width: w - 2, height: h - 2 },
            style: { fill: cell.low_sample ? { image: pattern, repeat: "repeat" } : style.fill },
            emphasis: { style: { stroke: CHART_TEXT.ink, lineWidth: 2 } },
          }];
          if (dest) {
            children.push({
              type: "text",
              silent: true,
              style: {
                x: cx, y: cy, text: percent(cell[metric], w < 80 ? 0 : 1), align: "center", verticalAlign: "middle",
                fill: cell.low_sample ? CHART_TEXT.muted : style.text, font: `700 ${w < 80 ? 15 : 19}px ${CHART_TEXT.mono}`,
              },
            });
          }
          return { type: "group", children };
        },
      }],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- title() depends only on cells and slots
  }, [cells, slots, metric, tall, width, dest]);

  if (!hub) {
    return (
      <div className="status">
        <p>Search for an airport or a route to see its best and worst times.</p>
        <button type="button" className="quiet" onClick={() => go({ origin: "ORD", dest: "AUS" })}>Try Chicago to Austin</button>
      </div>
    );
  }
  if (!route) return <p className="status" role="status">Loading flight times</p>;
  const solid = cells.filter(({ cell }) => !cell.low_sample && cell[metric] !== null);
  const by = (pick: (a: number, b: number) => boolean) =>
    solid.reduce((best, item) => (pick(item.cell[metric]!, best.cell[metric]!) ? item : best), solid[0]!);
  const [worst, best] = solid.length ? [by((a, b) => a > b), by((a, b) => a < b)] : [null, null];
  const name = METRICS.find((item) => item.value === metric)!.label.toLowerCase();
  const show = (index: number) => {
    const item = cells[index];
    if (item) open({ kind: "cell", title: title(index), cell: item.cell });
  };
  const late = metric === "delay_15_rate";
  return (
    <div className="view-body" ref={ref}>
      <div className="view-head">
        <h2>{dest ? `Best and worst times, ${hub.iata}–${dest.iata}` : `Best and worst times to leave ${hub.iata}`}</h2>
        <Segmented label="Measure" options={METRICS} value={metric} onChange={setMetric} />
      </div>
      {worst && best && (
        <p className="readline">
          Lowest: <b>{title(cells.indexOf(best))}</b> <b className="mono">{percent(best.cell[metric])}</b>. Highest:{" "}
          <b>{title(cells.indexOf(worst))}</b> <b className="mono">{percent(worst.cell[metric])}</b>.
        </p>
      )}
      <Canvas
        option={option}
        height={tall ? 640 : dest ? 380 : 330}
        label={worst && best ? `Heatmap of ${name} by weekday and departure time. Lowest on ${title(cells.indexOf(best))}, ${percent(best.cell[metric])}. Highest on ${title(cells.indexOf(worst))}, ${percent(worst.cell[metric])}.` : `Heatmap of ${name}. Every cell has under 30 flights.`}
        onClick={show}
      />
      <ul className="legend">
        {(late ? LATE_COLORS : SEVERE_COLORS).map((color, i) => (
          <li key={color}><i style={{ background: color }} aria-hidden="true" />{(late ? LATE_LABELS : SEVERE_LABELS)[i]}</li>
        ))}
        <li><i className="low-swatch" aria-hidden="true" />under 30 flights</li>
      </ul>
      <p className="note">All 22 months together, by scheduled local departure. Select a cell for its counts.</p>
      <DataTable
        caption="Rates by weekday and departure time"
        columns={["Departure", "Flights", ...METRICS.map((item) => item.label)]}
        rows={cells.map(({ cell }, i) => ({
          key: String(i),
          cells: [title(i), count(cell.n), ...METRICS.map((item) => percent(cell[item.value]))],
          onSelect: () => show(i),
        }))}
      />
    </div>
  );
}
