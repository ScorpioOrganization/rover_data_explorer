import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { CURRENT, STATE, ctx, summarySpec } from "./fixtures";
import { summaryType } from "./index";
import { readStyle } from "./style";

const TEXT = "routerboard_base_link_2_4ghz.interface";

describe("summaryType", () => {
  it("accepts fields on Y without X and Split", () => {
    const ok = summarySpec([CURRENT], [STATE]);
    expect(summaryType.accepts(ok.encodings, ctx)).toBe(true);
    const bad = [
      emptyViewSpec("summary"),
      summarySpec(["@time"]),
      addFieldToSpec(ok, "@time", "x"),
      addFieldToSpec(ok, STATE, "split"),
    ];
    for (const spec of bad) expect(summaryType.accepts(spec.encodings, ctx)).toBe(false);
  });

  it("takes any field but Time on Y", () => {
    const y = summaryType.shelves.find((s) => s.id === "y");
    const spec = emptyViewSpec("summary");
    for (const f of [CURRENT, STATE, TEXT]) expect(y?.accepts(f, ctx, spec)).toBe(true);
    expect(y?.accepts("@time", ctx, spec)).toBe("summary.refuse.time");
    expect(summaryType.ignoresStamp).toBe(true);
  });

  it("reads only a whole number of columns", () => {
    expect(readStyle({ columns: 3, other: 1 })).toEqual({ columns: 3 });
    for (const columns of [0, 2.5, "3", -1, 1000, null]) expect(readStyle({ columns })).toEqual({});
  });
});

describe("SummaryInspector", () => {
  function show(spec: ViewSpec) {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { Inspector } = summaryType;
    render(<Inspector spec={spec} ctx={ctx} onChange={onChange} />);
    return () => onChange.mock.lastCall?.[0];
  }
  const options = (name: string) =>
    [...(screen.getByRole("combobox", { name }) as HTMLSelectElement).options].map((o) => o.value);

  it("chooses the statistics of each field and offers only those that fit", () => {
    const changed = show(summarySpec([CURRENT], [STATE, "mean"], [TEXT]));
    fireEvent.change(screen.getByRole("combobox", { name: CURRENT }), { target: { value: "max" } });
    expect(changed()?.encodings.y.map((y) => y.aggregate)).toEqual(["max", "mean", null]);
    expect(options(CURRENT)).toContain("median");
    expect(options(TEXT)).toEqual(["", "count"]);
    // a mean of state codes says nothing, but one that is set already stays listed
    expect(options(STATE)).toContain("mean");
    expect(options(STATE)).not.toContain("sum");
  });

  it("sets the columns, empty is automatic", () => {
    const changed = show({ ...summarySpec([CURRENT]), style: { columns: 2 } });
    const input = screen.getByRole("spinbutton", { name: /tiles per row/i });
    fireEvent.change(input, { target: { value: "4" } });
    expect(changed()?.style).toEqual({ columns: 4 });
    fireEvent.change(input, { target: { value: "" } });
    expect(changed()?.style).toEqual({});
  });
});
