import { act, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "./plugins";
import { emptyViewSpec } from "../model/viewSpec";
import { registeredKinds, openPicker, openWorkspace, resetApp } from "../test/appHarness";
import { useWorkspaceStore } from "./stores/workspaceStore";

beforeEach(resetApp);

/** The elements that must explain themselves and do not. */
function withoutHelp(): string[] {
  return [
    ...document.querySelectorAll<HTMLElement>(
      "[data-panel], [data-inspector-section], [data-shelf]",
    ),
  ]
    .filter((el) => el.querySelector("[data-help-topic]") === null)
    .map((el) => JSON.stringify(el.dataset));
}

describe("help audit", () => {
  it("the empty workspace and the inspector without a view have help buttons", async () => {
    await openWorkspace();
    await screen.findByText(/No views yet/);
    const panels = [...document.querySelectorAll<HTMLElement>("[data-panel]")];
    expect(panels.map((el) => el.dataset.panel).sort()).toEqual([
      "conditions",
      "datatree",
      "inspector",
      "timeline",
      "workspace",
    ]);
    expect(withoutHelp()).toEqual([]);
  });

  it("the session picker has a help button", async () => {
    await openPicker();
    expect(document.querySelectorAll("[data-panel=sessions]")).toHaveLength(1);
    expect(withoutHelp()).toEqual([]);
  });

  it("every panel, inspector section and shelf has a help button", async () => {
    await openWorkspace();
    const kinds = registeredKinds();
    expect(kinds.length).toBeGreaterThanOrEqual(8);
    for (const kind of kinds) {
      act(() => {
        const ws = useWorkspaceStore.getState();
        for (const id of Object.keys(ws.views)) ws.removeView(id);
        ws.selectView(ws.addView(emptyViewSpec(kind)));
      });
      await waitFor(() =>
        expect(document.querySelectorAll("[data-shelf]").length, kind).toBeGreaterThan(0),
      );
      expect(document.querySelectorAll("[data-inspector-section]").length).toBeGreaterThan(3);
      expect(withoutHelp(), kind).toEqual([]);
    }
  });
});
