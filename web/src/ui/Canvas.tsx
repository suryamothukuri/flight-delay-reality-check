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
    <div className="canvas" role="img" aria-label={label}>
      <div ref={box} style={{ height }} />
    </div>
  );
}

export const CHART_TEXT = {
  sans: "'B612', sans-serif",
  mono: "'Flight Mono', 'B612', monospace",
  ink: "#1a1446",
  muted: "#4a446f",
  line: "#9fb6c9",
  control: "#7d7899",
  ground: "#ffffff",
};

export const TOOLTIP = {
  backgroundColor: "#1a1446",
  borderWidth: 0,
  confine: true, // stays inside the chart, so it never widens the page
  padding: [10, 14],
  extraCssText: "border-radius:14px;box-shadow:none",
  textStyle: { color: "#ffffff", fontFamily: CHART_TEXT.sans, fontSize: 14 },
};
