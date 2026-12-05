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

  it("returns a remove function that takes out only its own registration", () => {
    render(<Labels menu="newView" />);
    let removeX = noop;
    let removeY = noop;
    act(() => {
      removeX = registerMenuItem("newView", { id: "x", label: "x", order: 1, run: noop });
      removeY = registerMenuItem("newView", { id: "y", label: "y", order: 2, run: noop });
    });
    expect(screen.getByTestId("labels")).toHaveTextContent("x,y");
    act(() => removeX());
    expect(screen.getByTestId("labels")).toHaveTextContent("y");
    // a later item with the same id replaced the first one: the old remove leaves it alone
    let removeY2 = noop;
    act(() => {
      removeY2 = registerMenuItem("newView", { id: "y", label: "y2", order: 2, run: noop });
      removeY();
    });
    expect(screen.getByTestId("labels")).toHaveTextContent("y2");
    act(() => removeY2());
    expect(screen.getByTestId("labels")).toHaveTextContent("");
  });

  it("hands out a copy, so a caller that sorts it cannot change the store", () => {
    registerMenuItem("help", { id: "h1", label: "first", order: 1, run: noop });
    registerMenuItem("help", { id: "h2", label: "second", order: 2, run: noop });
    function Sorter() {
      useMenuItems("help").sort((a, b) => b.order - a.order);
      return null;
    }
    render(
      <>
        <Sorter />
        <Labels menu="help" />
      </>,
    );
    expect(screen.getByTestId("labels")).toHaveTextContent("first,second");
  });
});
