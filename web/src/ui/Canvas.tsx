import { CustomChart, LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import { init, use as register, type EChartsCoreOption, type EChartsType } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";

register([CustomChart, LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

interface Props {
  option: EChartsCoreOption;
  height: number;
  /** Read out instead of the canvas. The full numbers are in the table below each chart. */
  label: string;
  onClick?(index: number): void;
}

/** An ECharts canvas that follows its container's width. */
export function Canvas({ option, height, label, onClick }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType | null>(null);
  const click = useRef(onClick);
  useEffect(() => {
    click.current = onClick;
  }, [onClick]);
  useEffect(() => {
    const element = box.current!;
    const instance = init(element, null, { renderer: "canvas" });
    chart.current = instance;
    instance.on("click", (event) => click.current?.(event.dataIndex));
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.dispose();
    };
  }, []);
  useEffect(() => {
    chart.current?.setOption(option, { notMerge: true });
  }, [option, height]);
  return (
    <div role="img" aria-label={label}>
      <div ref={box} style={{ height }} />
    </div>
  );
}

export const CHART_TEXT = {
  sans: "'Archivo Variable', sans-serif",
  mono: "'Flight Mono', 'Archivo Variable', monospace",
  ink: "#ECE8DC",
  muted: "#A7B3B6",
  line: "#46565F",
  control: "#768890",
  ground: "#1A2429",
};

export const TOOLTIP = {
  backgroundColor: "#28353C",
  borderColor: "#768890",
  borderWidth: 1,
  padding: [8, 12],
  extraCssText: "border-radius:2px;box-shadow:none",
  textStyle: { color: "#ECE8DC", fontFamily: CHART_TEXT.sans, fontSize: 14 },
};
