import { useMemo, useState } from "react";
import type { ViewProps } from "../app/types";
import { records } from "../exports/table";
import type { HeatCell } from "../exports/types";
import { fade, LATE_COLORS, LATE_LABELS, LATE_TEXT, lateTier } from "../lib/colors";
import { count, percent } from "../lib/format";
import { hourLabel, WEEKDAYS } from "../lib/time";
import { Canvas, CHART_TEXT, TOOLTIP } from "../ui/Canvas";
import { DataTable } from "../ui/DataTable";
import { Figure } from "../ui/Figure";
import { Segmented } from "../ui/Segmented";
import { useWidth } from "../ui/useWidth";
import "./timing.css";
import { basisOf, canceledIn, DAY, ENOUGH, extremes, idleHours, isThin, splitWindows, type Metric } from "./timingData";

const METRICS: { value: Metric; label: string; title: string }[] = [
  { value: "delay_15_rate", label: "15+ min late", title: "Share of completed flights landing 15+ minutes late" },
  { value: "severe_3hr_cancel_rate", label: "3+ hours late or canceled", title: "Share of flights canceled or landing 3+ hours late" },
  { value: "cancel_rate", label: "Canceled", title: "Share of scheduled flights canceled" },
];
/** The two rarer outcomes use the same nine colors with their own, lower steps. */
const SEVERE_BREAKS = [0.01, 0.02, 0.03, 0.04, 0.06, 0.08, 0.12, 0.16];
const SEVERE_LABELS = ["under 1%", "1–2%", "2–3%", "3–4%", "4–6%", "6–8%", "8–12%", "12–16%", "16% or more"];

const look = (metric: Metric, rate: number) => {
  const tier = metric === "delay_15_rate" ? lateTier(rate) : SEVERE_BREAKS.filter((limit) => rate >= limit).length;
  return { fill: LATE_COLORS[tier]!, text: LATE_TEXT[tier]! };
};

/** Keeps "5 AM" on one line. */
const unbroken = (text: string) => text.replace(/ (?=[AP]M)/g, "\u00a0");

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

export default function TimingView({ hub, route, dest, url, open, go }: ViewProps) {
  const [metric, setMetric] = useState<Metric>("delay_15_rate");
  const [hoursFor, setHoursFor] = useState<string | null>(null);
  const [ref, width] = useWidth<HTMLDivElement>();
  const pair = dest ? `${hub?.iata}–${dest.iata}` : null;
  // The hourly choice belongs to one route. A new search starts on its own route again.
  const byHour = !pair || hoursFor === pair;
  const narrow = width < 640;
  const tall = byHour && narrow; // 24 columns do not fit a phone, so hours become rows
  const { cells, slots, idle } = useMemo(() => {
    if (!route) return { cells: [], slots: [], idle: [] };
    if (byHour) {
      const rows = records(route.origin_heatmap);
      const used = new Set(rows.map((row) => row.hour));
      const hours = DAY.filter((hour) => used.has(hour));
      return { cells: rows.map((row) => ({ cell: row as HeatCell, slot: hours.indexOf(row.hour) })), slots: hours.map(hourLabel), idle: idleHours(used) };
    }
    const rows = records(route.heatmap).filter((row) => row.dest_id === dest?.dest_id);
    const windows = splitWindows(new Set(rows.map((row) => row.dep_window)));
    return {
      cells: rows.map((row) => ({ cell: row as HeatCell, slot: windows.shown.findIndex((item) => item.id === row.dep_window) })),
      slots: windows.shown.map((item) => item.hours), idle: windows.idle.map((item) => item.hours),
    };
  }, [route, dest, byHour]);
  const title = ({ cell, slot }: (typeof cells)[number]) => `${WEEKDAYS[cell.weekday - 1]}, ${slots[slot]}`;

  const option = useMemo(() => {
    const pattern = hatch();
    const twoLines = !byHour && (width - 76) / slots.length < 80; // "9 AM–3 PM" is 72 px wide
    const you = url.weekday === null ? null : WEEKDAYS[url.weekday - 1]!.slice(0, 3);
    const days = WEEKDAYS.map((day) => day.slice(0, 3));
    const axis = (data: string[], isSlots: boolean, vertical: boolean) => ({
      type: "category" as const,
      data,
      inverse: vertical,
      position: vertical ? undefined : ("top" as const),
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: {
        color: CHART_TEXT.ink, fontFamily: CHART_TEXT.sans, fontSize: narrow ? 13 : 14, lineHeight: 17,
        interval: isSlots && byHour && !vertical ? (index: number) => index % (width < 1000 ? 3 : 2) === 1 : 0,
        formatter: (text: string) => (!isSlots && text === you ? `{you|${text}${narrow ? "\n" : " "}(you)}` : isSlots && twoLines ? text.replace(/(?<=M)–/, "–\n") : text),
        rich: { you: { fontWeight: 700, color: CHART_TEXT.ink, fontFamily: CHART_TEXT.sans, fontSize: tall ? 11 : narrow ? 13 : 14, lineHeight: 17 } },
      },
    });
    return {
      animation: false,
      grid: { left: tall ? 58 : you && !narrow ? 88 : 48, right: 4, top: (tall && you) || twoLines ? 46 : 32, bottom: 4 },
      xAxis: tall ? axis(days, false, false) : axis(slots, true, false),
      yAxis: tall ? axis(slots, true, true) : axis(days, false, true),
      tooltip: {
        ...TOOLTIP,
        formatter: ({ dataIndex }: { dataIndex: number }) => {
          const { cell } = cells[dataIndex]!;
          const line = (name: string, value: string) =>
            `<div style="display:flex;justify-content:space-between;gap:24px"><span>${name}</span><b style="font-family:${CHART_TEXT.mono}">${value}</b></div>`;
          return (
            `<b>${title(cells[dataIndex]!)}</b>${line("Scheduled", count(cell.n))}${line("Completed", count(cell.completed_n))}${line("Canceled", count(canceledIn(cell)))}` +
            METRICS.map((item) => line(item.label, percent(cell[item.value]))).join("") +
            (cell.low_sample ? "<div>Fewer than 30 flights, mostly noise</div>" : isThin(cell, metric) ? `<div>Under ${ENOUGH} flights, a rough guide</div>` : "")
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
          const thin = isThin(cell, metric);
          const children: object[] = [{
            type: "rect",
            shape: { x: cx - w / 2 + 1, y: cy - h / 2 + 1, width: w - 2, height: h - 2 },
            style: { fill: cell.low_sample || cell[metric] === null ? { image: pattern, repeat: "repeat" } : thin ? fade(style.fill) : style.fill },
            emphasis: { style: { stroke: CHART_TEXT.ink, lineWidth: 2 } },
          }];
          // A faded cell keeps its real color as a thin line, so it is not taken for a low rate.
          if (thin) {
            const bar = h < 40 ? 3 : 4;
            children.push({ type: "rect", silent: true, shape: { x: cx - w / 2 + 1, y: cy + h / 2 - 1 - bar, width: w - 2, height: bar }, style: { fill: style.fill } });
          }
          if (!byHour) {
            // On hatching, the number sits on a plain white tag so the lines never cross it.
            children.push({
              type: "text",
              silent: true,
              style: {
                x: cx, y: cy, text: percent(cell[metric]), align: "center", verticalAlign: "middle",
                fill: cell.low_sample || thin ? CHART_TEXT.ink : style.text, font: `${cell.low_sample || thin ? 400 : 700} ${w < 80 ? 13 : w < 130 ? 15 : 18}px ${CHART_TEXT.mono}`,
                ...(cell.low_sample && { backgroundColor: CHART_TEXT.ground, padding: [3, w < 60 ? 2 : 6], borderRadius: 6 }),
              },
            });
          }
          return { type: "group", children };
        },
      }],
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- title() depends only on slots
  }, [cells, slots, metric, tall, narrow, width, byHour, url.weekday]);

  if (!hub) {
    return (
      <div className="status">
        <p>Search for an airport or a route to see its best and worst times.</p>
        <button type="button" className="quiet" onClick={() => go({ origin: "ORD", dest: "AUS" })}>Try Chicago to Austin</button>
      </div>
    );
  }
  if (!route) return <p className="status" role="status">Loading flight times</p>;
  const measure = METRICS.find((item) => item.value === metric)!;
  const { solid, rough, lowest, highest } = extremes(cells, metric);
  const show = (index: number) => {
    const item = cells[index];
    if (item) open({ kind: "cell", title: title(item), cell: item.cell });
  };
  const where = byHour ? `all departures from ${hub.iata}` : pair;
  const inOrder = [...cells].sort((a, b) => a.cell.weekday - b.cell.weekday || a.slot - b.slot);
  const few = cells.some(({ cell }) => cell.low_sample);
  const thin = cells.some(({ cell }) => isThin(cell, metric));
  const card = (kind: "lowest" | "highest", found: NonNullable<typeof lowest>) => (
    <div className={`extreme ${kind}`} data-extreme={kind}>
      <dt>{kind === "lowest" ? "Lowest" : "Highest"} <b>{WEEKDAYS[found.item.cell.weekday - 1]}, <span className="keep">{slots[found.item.slot]}</span></b></dt>
      <dd>
        <Figure text={percent(found.item.cell[metric])} />
        <small>of {count(basisOf(found.item.cell, metric).n)} {basisOf(found.item.cell, metric).of}{found.ties > 0 && `. ${count(found.ties)} other ${found.ties === 1 ? "slot has" : "slots have"} the same rate`}</small>
      </dd>
    </div>
  );
  return (
    <div className="view-body" ref={ref}>
      <div className="view-head">
        <h2>{byHour ? `Best and worst times to leave ${hub.iata}` : `Best and worst times, ${pair}`}</h2>
        <div className="controls">
          {pair && (
            <Segmented
              label="Flights shown"
              options={[{ value: "route", label: pair }, { value: "hours", label: `All of ${hub.iata} by hour` }]}
              value={byHour ? "hours" : "route"}
              onChange={(value) => setHoursFor(value === "hours" ? pair : null)}
            />
          )}
          <Segmented label="Measure" options={METRICS} value={metric} onChange={setMetric} />
        </div>
      </div>
      <div className="timing">
        {lowest && highest ? (
          <div className="extremes-side">
            <dl className="extremes">{card("lowest", lowest)}{card("highest", highest)}</dl>
            {rough && <p className="note">Hardly any slot here has 100 flights, so these use slots with 30 or more. Treat them as a rough guide.</p>}
          </div>
        ) : (
          <div className="extremes none">
            <h3>{solid ? "No best or worst time" : "Too few flights to pick a best time"}</h3>
            <p>
              {solid === 0
                ? `All ${count(cells.length)} day and time slots have fewer than 30 flights, so their rates are mostly noise.`
                : solid === 1
                  ? "Only one day and time slot has 30 or more flights, so there is nothing to compare it with."
                  : `All the slots with ${rough ? 30 : 100} or more flights have the same rate.`}
            </p>
            {!byHour && solid < 2 && <button type="button" className="quiet" onClick={() => setHoursFor(pair)}>See all of {hub.iata} by hour</button>}
          </div>
        )}
        <div className="card heat">
          <p className="chart-title">{measure.title}, {where}</p>
          <Canvas
            option={option}
            height={tall ? slots.length * 27 + 50 : byHour ? 360 : 420}
            label={`Heatmap by weekday and departure time. ${measure.title}, ${where}. ${lowest && highest ? `Lowest on ${title(lowest.item)}, ${percent(lowest.item.cell[metric])}. Highest on ${title(highest.item)}, ${percent(highest.item.cell[metric])}.` : solid ? "No slot stands out." : "Every slot has fewer than 30 flights."}`}
            onClick={show}
          />
          <ul className="legend">
            {LATE_COLORS.map((color, i) => (
              <li key={color}><i style={{ background: color }} aria-hidden="true" />{(metric === "delay_15_rate" ? LATE_LABELS : SEVERE_LABELS)[i]}</li>
            ))}
            {thin && <li><i className="thin-swatch" aria-hidden="true" />under {ENOUGH} flights</li>}
            {few && <li><i className="low-swatch" aria-hidden="true" />fewer than 30 flights</li>}
          </ul>
          <p className="note" data-timing-note>
            All 22 months together, by scheduled local departure.
            {idle.length > 0 && ` No flights ${byHour ? `leave ${hub.iata}` : `on ${pair} leave`} ${unbroken(idle.join(" or "))}.`}
            {cells.length < slots.length * 7 && " A blank cell had no flights."} {thin && ` Faded boxes have under ${ENOUGH} flights${lowest && !rough ? " and are left out of Lowest and Highest" : ""}.`} Select a cell for its counts.
          </p>
        </div>
      </div>
      <DataTable
        caption="Rates by weekday and departure time"
        columns={["Departure", "Scheduled", "Completed", "Canceled", ...METRICS.map((item) => item.label)]}
        rows={inOrder.map((item) => ({
          key: String(cells.indexOf(item)),
          cells: [title(item), count(item.cell.n), count(item.cell.completed_n), count(canceledIn(item.cell)), ...METRICS.map(({ value }) => percent(item.cell[value]))],
          onSelect: () => show(cells.indexOf(item)),
        }))}
      />
    </div>
  );
}
