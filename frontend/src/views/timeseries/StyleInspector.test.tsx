import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { TimeSeriesStyleInspector } from "./StyleInspector";

const ctx = makeSchemaContext(testSchema);

function show(spec: ViewSpec) {
  const onChange = vi.fn<(next: ViewSpec) => void>();
  render(<TimeSeriesStyleInspector spec={spec} ctx={ctx} onChange={onChange} />);
  return onChange;
}

const spec = addFieldToSpec(
  addFieldToSpec(emptyViewSpec("timeseries"), "vesc1_current.data"),
  "vesc1_temperature.data",
);

const right = { axes: { "vesc1_temperature.data": 1 } };

describe("StyleInspector", () => {
  it("writes axis labels, ranges and the band switch into the style", () => {
    const onChange = show({ ...spec, style: { other: 1, ...right } });
    fireEvent.change(screen.getByLabelText("Left axis label"), { target: { value: "Current" } });
    expect(onChange.mock.lastCall?.[0].style).toEqual({
      other: 1,
      ...right,
      yLabel: ["Current", null],
    });

    fireEvent.change(screen.getByLabelText("Right axis max"), { target: { value: "80" } });
    expect(onChange.mock.lastCall?.[0].style).toMatchObject({
      yRange: [
        [null, null],
        [null, 80],
      ],
    });

    const band = screen.getByRole("switch", { name: /min and max band/ });
    expect(band).toHaveAttribute("aria-checked", "true");
    fireEvent.click(band);
    expect(onChange.mock.lastCall?.[0].style).toMatchObject({ showRange: false });
  });

  it("shows the units as the axis label placeholder", () => {
    show({ ...spec, style: right });
    expect(screen.getByLabelText("Left axis label")).toHaveAttribute("placeholder", "A");
    expect(screen.getByLabelText("Right axis label")).toHaveAttribute("placeholder", "°C");
  });

  it("shows the axes in use only", () => {
    show(spec);
    expect(screen.getByLabelText("Left axis label")).toBeInTheDocument();
    expect(screen.queryByLabelText("Right axis label")).toBeNull();
  });

  it("writes the range of an outer axis", () => {
    const onChange = show({ ...spec, style: { axes: { "vesc1_temperature.data": 2 } } });
    fireEvent.change(screen.getByLabelText("Left 2 axis min"), { target: { value: "5" } });
    expect(onChange.mock.lastCall?.[0].style).toMatchObject({
      yRange: [
        [null, null],
        [null, null],
        [5, null],
      ],
    });
  });
});
