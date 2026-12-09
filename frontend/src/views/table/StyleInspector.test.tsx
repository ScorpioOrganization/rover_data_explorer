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

/** A table without Y fields (as a file may hold one): every column of its topic. */
function allColumnsSpec(style: Record<string, unknown> = {}): ViewSpec {
  const s = addFieldToSpec(emptyViewSpec("table"), "robot_pose.pose.position.z", "tooltip");
  return { ...s, style };
}

describe("StyleInspector", () => {
  it("has no column chooser while Y lists the columns", () => {
    render(<TableStyleInspector spec={poseSpec()} ctx={ctx} onChange={vi.fn()} />);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByRole("group", { name: "Columns" })).toBeNull();
  });

  it("without Y fields hides and shows data columns through style.columns", () => {
    const onChange = vi.fn<(next: ViewSpec) => void>();
    const { rerender } = render(
      <TableStyleInspector spec={allColumnsSpec()} ctx={ctx} onChange={onChange} />,
    );
    fireEvent.click(screen.getByRole("switch", { name: "pose.position.x" }));
    expect(onChange.mock.calls[0]![0].style.columns).toEqual([
      "pose.position.y",
      "pose.position.z",
    ]);

    rerender(
      <TableStyleInspector
        spec={allColumnsSpec({ columns: ["pose.position.y", "pose.position.z"] })}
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
