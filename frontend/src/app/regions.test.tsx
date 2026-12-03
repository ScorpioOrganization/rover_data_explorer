import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Region, registerRegion, registerSessionEffect, SessionEffects } from "./regions";

describe("regions", () => {
  it("renders the registered component and nothing when missing", () => {
    const { container } = render(<Region id="timeline" />);
    expect(container).toBeEmptyDOMElement();
    act(() => registerRegion("timeline", () => <p>first</p>));
    expect(screen.getByText("first")).toBeInTheDocument();
    act(() => registerRegion("timeline", () => <p>second</p>));
    expect(screen.queryByText("first")).toBeNull();
    expect(screen.getByText("second")).toBeInTheDocument();
  });

  it("runs every session effect while SessionEffects is rendered", () => {
    let runs = 0;
    registerSessionEffect("count", () => {
      runs += 1;
    });
    render(<SessionEffects />);
    expect(runs).toBeGreaterThan(0);
  });
});
