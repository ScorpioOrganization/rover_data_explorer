import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { registerMenuItem, useMenuItems, type HeaderMenuId } from "./menus";

function Labels(p: { menu: HeaderMenuId }) {
  const items = useMenuItems(p.menu);
  return <p data-testid="labels">{items.map((i) => i.label).join(",")}</p>;
}

const noop = () => {};

describe("menus", () => {
  it("sorts by order and replaces items with the same id", () => {
    registerMenuItem("export", { id: "b", label: "b", order: 20, run: noop });
    registerMenuItem("export", { id: "a", label: "a", order: 10, run: noop });
    registerMenuItem("export", { id: "c", label: "c", order: 30, run: noop });
    registerMenuItem("export", { id: "b", label: "b2", order: 5, run: noop });
    render(<Labels menu="export" />);
    expect(screen.getByTestId("labels")).toHaveTextContent("b2,a,c");
  });

  it("re-renders users when an item is registered later", () => {
    render(<Labels menu="templates" />);
    expect(screen.getByTestId("labels")).toHaveTextContent("");
    act(() => registerMenuItem("templates", { id: "t", label: "late", order: 1, run: noop }));
    expect(screen.getByTestId("labels")).toHaveTextContent("late");
  });
});
