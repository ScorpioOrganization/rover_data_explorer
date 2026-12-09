import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { testSchema } from "../../test/fixtures/schema";
import { TableStyleInspector } from "./StyleInspector";

const ctx = makeSchemaContext(testSchema);

function poseSpec(style: Record<string, unknown> = {}): ViewSpec {
  let s = emptyViewSpec("table");
  s = addFieldToSpec(s, "robot_pose.pose.position.x", "y");
  s = addFieldToSpec(s, "robot_pose.pose.position.y", "y");
  return { ...s, style };
}

describe("StyleInspector", () => {
  it("hides and shows data columns through style.columns", () => {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { rerender } = render(
      <TableStyleInspector spec={poseSpec()} ctx={ctx} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "pose.position.x" }));
    expect(onChange.mock.calls[0]![0].style.columns).toEqual(["pose.position.y"]);

    rerender(
      <TableStyleInspector
        spec={poseSpec({ columns: ["pose.position.y"] })}
        ctx={ctx}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("switch", { name: "pose.position.x" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(screen.getByRole("switch", { name: "pose.position.x" }));
    // all shown again: the default, no key
    expect(onChange.mock.calls[1]![0].style).not.toHaveProperty("columns");
  });

  it("clears the sort and the filters", () => {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    render(
      <TableStyleInspector
        spec={poseSpec({ sort: { column: "t_ns", desc: true }, filters: { x: "<3" }, other: 1 })}
        ctx={ctx}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear sort and filters" }));
    expect(onChange.mock.calls[0]![0].style).toEqual({ other: 1 });
  });
});
