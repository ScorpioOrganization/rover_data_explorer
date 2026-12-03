import { act, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as echartsCore from "echarts/core";
import { optionToSvg, useECharts, type EChartsOption } from "./echarts";

// jsdom has no canvas: give zrender a 2d context whose methods do nothing, so that no
// "Not implemented: HTMLCanvasElement getContext" is printed and text measuring works.
function fakeContext(): CanvasRenderingContext2D {
  const target: Record<string, unknown> = {};
  return new Proxy(target, {
    get(t, prop: string) {
      if (prop === "measureText") return (s: string) => ({ width: s.length * 6 });
      if (prop === "canvas") return document.createElement("canvas");
      if (prop in t) return t[prop];
      return () => undefined;
    },
    set(t, prop: string, value) {
      t[prop] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

beforeEach(() => {
  // jsdom lays nothing out: give every element a size, as ECharts wants one.
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext()) as unknown as HTMLCanvasElement["getContext"]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const OPTION: EChartsOption = {
  xAxis: { type: "value" },
  yAxis: { type: "value" },
  series: [{ type: "line", data: [[0, 1]] }],
};

// A test action with an event, so that a chart can be made to emit an event without a hit test.
echartsCore.registerAction({ type: "rdeTest", event: "rdeTest", update: "none" }, () => {});

function LateChart(p: { onEvent: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [show, setShow] = useState(false);
  useECharts(ref, OPTION, { rdeTest: p.onEvent });
  return (
    <>
      <button type="button" onClick={() => setShow((v) => !v)}>
        toggle
      </button>
      {show ? <div ref={ref} data-testid="chart" style={{ width: 100, height: 100 }} /> : null}
    </>
  );
}

function chartOf(container: HTMLElement) {
  return echartsCore.getInstanceByDom(
    container.querySelector('[data-testid="chart"]') as HTMLDivElement,
  );
}

describe("echarts", () => {
  it("optionToSvg returns an svg document", async () => {
    const blob = optionToSvg(
      {
        xAxis: { type: "value" },
        yAxis: { type: "value" },
        series: [
          {
            type: "line",
            data: [
              [0, 1],
              [1, 3],
              [2, 2],
            ],
          },
        ],
      },
      400,
      300,
    );
    expect(blob.type).toBe("image/svg+xml");
    const text = await blob.text();
    expect(text.startsWith("<svg")).toBe(true);
    expect(text).toContain("<path");
  });

  it("useECharts creates the chart when the div mounts after the first render", () => {
    const { container } = render(<LateChart onEvent={() => {}} />);
    expect(container.querySelector('[data-testid="chart"]')).toBeNull();
    fireEvent.click(screen.getByText("toggle"));
    expect(chartOf(container)).toBeDefined();
  });

  it("useECharts rebinds the events when the chart is created again", () => {
    const onEvent = vi.fn();
    const { container } = render(<LateChart onEvent={onEvent} />);
    fireEvent.click(screen.getByText("toggle"));
    const first = chartOf(container);
    act(() => first?.dispatchAction({ type: "rdeTest" }));
    expect(onEvent).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByText("toggle"));
    fireEvent.click(screen.getByText("toggle"));
    const second = chartOf(container);
    expect(second).toBeDefined();
    expect(second).not.toBe(first);
    onEvent.mockClear();
    act(() => second?.dispatchAction({ type: "rdeTest" }));
    expect(onEvent).toHaveBeenCalledTimes(1);
  });
});
