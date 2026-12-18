import { afterEach, describe, expect, it, vi } from "vitest";
import type { Encoding } from "../../model/generated/Encoding";
import type { Interval } from "../../model/generated/Interval";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { at } from "../../test/fixtures/schema";
import { forgetTextWidths } from "../common/textWidth";
import { buildEventsOption, eventLanes, itemAt, BANDS_ID, MARKERS_ID } from "./buildOption";
import { eventsCtx as ctx, eventsTable, sampleRows } from "./fixtures";
import type { EventsStyle } from "./style";

const window: Interval = { t0_ns: at(100), t1_ns: at(200) };
const colors = {
  accent: "#cc6018",
  panel: "#444444",
  bg: "#2a2a2a",
  text: "#e6e6e6",
  border: "#5a5a5a",
  error: "#ff6b6b",
  warn: "#ffb84d",
  categorical: ["#c1", "#c2", "#c3", "#c4", "#c5", "#c6", "#c7", "#c8"],
};

const FIELDS = ["autonomy_manager_state.state", "errors_counter.data", "warnings_counter.data"];

function specOf(fields: string[], style: EventsStyle = {}): ViewSpec {
  let spec = emptyViewSpec("events");
  for (const f of fields) spec = addFieldToSpec(spec, f, "y");
  return { ...spec, style: style as Record<string, unknown> };
}

interface Item {
  value: number[];
  name: string;
  itemStyle: { color: string };
}
interface SeriesOut {
  id?: string;
  type?: string;
  data?: Item[];
  markArea?: { data?: unknown[] };
  markLine?: { data?: { xAxis?: number }[] };
}

function build(over: Partial<Parameters<typeof buildEventsOption>[0]> = {}) {
  const spec = over.spec ?? specOf(FIELDS);
  const option = buildEventsOption({
    table: eventsTable(sampleRows),
    spec,
    ctx,
    style: {},
    window,
    keep: null,
    highlight: null,
    playheadNs: null,
    hoverNs: null,
    utc: true,
    mode: "clock",
    colors,
    ...over,
  });
  const series = (option.series ?? []) as SeriesOut[];
  const yAxis = option.yAxis as { type: string; data: string[]; inverse: boolean };
  const byId = (id: string) => series.find((s) => s.id === id);
  return { option, series, yAxis, byId };
}

describe("buildOption", () => {
  it("one lane per y field in order", () => {
    const { yAxis } = build();
    expect(yAxis.type).toBe("category");
    expect(yAxis.inverse).toBe(true);
    expect(yAxis.data).toEqual(FIELDS);

    // the style reorders and hides lanes; a lane without rows stays
    const style: EventsStyle = {
      laneOrder: ["warnings_counter.data", "estop.data"],
      hidden: ["errors_counter.data"],
    };
    const spec = specOf([...FIELDS, "estop.data"], style);
    const reordered = build({ spec, style });
    expect(reordered.yAxis.data).toEqual([
      "warnings_counter.data",
      "estop.data",
      "autonomy_manager_state.state",
    ]);
    // the hidden lane draws no markers
    const markers = reordered.byId(MARKERS_ID)?.data ?? [];
    expect(markers.map((m) => m.name)).toEqual(["+2"]);
    expect(markers[0]?.value[0]).toBe(0);
  });

  it("bands carry enum labels and colours by value", () => {
    const { byId } = build();
    const bands = byId(BANDS_ID)?.data ?? [];
    expect(bands.map((b) => b.name)).toEqual(["EXECUTE", "HALT", "RESUME"]);
    const halt = bands.find((b) => b.name === "HALT");
    expect(halt?.value.slice(0, 3)).toEqual([0, at(130), at(170)]);
    expect(halt?.itemStyle.color).toBe(colors.categorical[2 % 8]);
    expect(bands[0]?.itemStyle.color).toBe(colors.categorical[1]);
    // values past the palette cycle; a band without a value is coloured by its label
    const cycled = build({
      table: eventsTable([
        { lane: "autonomy_manager_state.state", s0: 100, s1: 110, label: "X", value: 10 },
        { lane: "autonomy_manager_state.state", s0: 110, s1: 120, label: "1.5", value: null },
        { lane: "autonomy_manager_state.state", s0: 120, s1: 130, label: "1.5", value: null },
      ]),
    });
    const items = cycled.byId(BANDS_ID)?.data ?? [];
    expect(items[0]?.itemStyle.color).toBe(colors.categorical[2]);
    expect(colors.categorical).toContain(items[1]?.itemStyle.color);
    expect(items[1]?.itemStyle.color).toBe(items[2]?.itemStyle.color);
  });

  it("markers for counters use error and warn colours", () => {
    const { byId, yAxis } = build({
      table: eventsTable([
        ...sampleRows,
        { lane: "estop.data", s0: 140, s1: 140, label: "1", value: 1 },
      ]),
      spec: specOf([...FIELDS, "estop.data"]),
    });
    expect(yAxis.data).toHaveLength(4);
    const markers = byId(MARKERS_ID)?.data ?? [];
    const of = (name: string) => markers.find((m) => m.name === name);
    expect(of("+1")?.itemStyle.color).toBe(colors.error);
    expect(of("+1")?.value).toEqual([1, at(150)]);
    expect(of("+2")?.itemStyle.color).toBe(colors.warn);
    expect(of("1")?.itemStyle.color).toBe(colors.text);
  });

  it("draws the playhead, the hover and the condition bands", () => {
    const { byId } = build({
      playheadNs: at(150),
      hoverNs: at(160),
      highlight: [{ t0_ns: at(110), t1_ns: at(120) }],
      keep: [{ t0_ns: at(100), t1_ns: at(180) }],
    });
    const overlay = byId("overlay");
    expect(overlay?.markLine?.data?.map((d) => d.xAxis)).toEqual([at(150), at(160)]);
    // one highlight band and the excluded time 180 s to 200 s
    expect(overlay?.markArea?.data).toHaveLength(2);
  });

  it("reads lanes in lane order with null values kept", () => {
    const table = eventsTable([
      { lane: "errors_counter.data", s0: 150, s1: 150, label: "+1", value: null },
    ]);
    const lanes = eventLanes(table, specOf(FIELDS), {});
    expect(lanes.map((l) => l.field)).toEqual(FIELDS);
    expect(lanes[1]?.items).toEqual([
      { t0: at(150), t1: at(150), label: "+1", value: null, tips: [] },
    ]);
  });

  it("finds the band or the nearest marker at a time", () => {
    const lanes = eventLanes(eventsTable(sampleRows), specOf(FIELDS), {});
    const [state, errors] = lanes;
    expect(itemAt(state?.items ?? [], at(140), 1e9)?.label).toBe("HALT");
    expect(itemAt(state?.items ?? [], at(260), 1e9)).toBeNull();
    expect(itemAt(errors?.items ?? [], at(150.5), 1e9)?.label).toBe("+1");
    expect(itemAt(errors?.items ?? [], at(152), 1e9)).toBeNull();
  });
});

describe("lane label column", () => {
  const STATE = "autonomy_manager_state.state";
  const labelOf = (option: ReturnType<typeof build>["option"], field: string): string => {
    const y = option.yAxis as { axisLabel: { formatter: (f: string) => string } };
    return y.axisLabel.formatter(field);
  };
  const leftOf = (option: ReturnType<typeof build>["option"]) =>
    (option.grid as { left: number }).left;

  it("takes at most 40 % of a narrow view; the label is cut at its start", () => {
    const { option } = build({ spec: specOf([STATE]), width: 310 });
    expect(leftOf(option)).toBeLessThanOrEqual(0.4 * 310);
    expect(leftOf(option)).toBeGreaterThanOrEqual(64);
    const label = labelOf(option, STATE);
    expect(label).toContain("{name|..");
    expect(label).toContain("state}");
    expect(label).not.toContain(STATE);
  });

  it("keeps the whole label when the view is wide enough", () => {
    const wide = build({ spec: specOf([STATE]), width: 1200 });
    const unknown = build({ spec: specOf([STATE]) });
    expect(leftOf(wide.option)).toBe(leftOf(unknown.option));
    expect(labelOf(wide.option, STATE)).toContain(`{name|${STATE}}`);
  });
});

describe("measured label widths", () => {
  afterEach(() => vi.restoreAllMocks());

  it("the label column follows the measured width of the text", () => {
    const leftFor = (px: number) => {
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() => ({
        measureText: (s: string) => ({ width: s.length * px }),
      })) as unknown as HTMLCanvasElement["getContext"]);
      forgetTextWidths();
      const { option } = build({ spec: specOf(["errors_counter.data"]), width: 1200 });
      return (option.grid as { left: number }).left;
    };
    // 19 characters and the 12 px gap
    expect(leftFor(5)).toBe(19 * 5 + 12);
    expect(leftFor(9)).toBe(19 * 9 + 12);
  });
});

describe("time format", () => {
  const timeEnc = (time_format: Encoding["time_format"]): Encoding => ({
    field: "@time",
    aggregate: null,
    bin: null,
    time_format,
    use_stamp: false,
  });
  type Axis = {
    axisLabel: { formatter(v: number): string };
    axisPointer: { label: { formatter(p: { value: unknown }): string } };
  };
  function texts(x: Encoding | null, mode: "clock" | "since_start") {
    const spec = specOf(FIELDS);
    const { option } = build({ spec: { ...spec, encodings: { ...spec.encodings, x } }, mode });
    const axis = option.xAxis as Axis;
    return [axis.axisLabel.formatter(at(83)), axis.axisPointer.label.formatter({ value: at(83) })];
  }

  it("Time without time_format follows the mode", () => {
    expect(texts(null, "since_start")).toEqual(["T+00:01:23", "T+00:01:23"]);
    expect(texts(timeEnc(null), "since_start")).toEqual(["T+00:01:23", "T+00:01:23"]);
    expect(texts(timeEnc(null), "clock")).toEqual(["22:14:43", "22:14:43.000"]);
  });

  it("an explicit time_format wins over the mode", () => {
    expect(texts(timeEnc("clock"), "since_start")).toEqual(["22:14:43", "22:14:43.000"]);
    expect(texts(timeEnc("seconds_since_start"), "since_start")).toEqual(["83.0 s", "83.0 s"]);
    expect(texts(timeEnc("since_start"), "clock")).toEqual(["T+00:01:23", "T+00:01:23"]);
  });
});
