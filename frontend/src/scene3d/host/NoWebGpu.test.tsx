import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import "../../app/plugins";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { emptyViewSpec } from "../../model/viewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { NothingDrawnError, getViewHandle } from "../../views/viewHandles";
import type { WebGpuStatus } from "../webgpu";
import { NoWebGpu } from "./NoWebGpu";

const REASONS: Extract<WebGpuStatus, { ok: false }>["reason"][] = [
  "insecure-context",
  "no-navigator-gpu",
  "no-adapter",
  "no-offscreen-canvas",
];

const initial = useWorkspaceStore.getState();
beforeEach(() => {
  useWorkspaceStore.setState(initial, true);
  useSessionStore.setState({ key: "k", schema: TEST_SCHEMA, ctx: makeSchemaContext(TEST_SCHEMA) });
});

describe("NoWebGpu", () => {
  it("explains the reason and offers Map 2D", () => {
    const spec = { ...emptyViewSpec("scene3d"), title: "Scene" };
    useWorkspaceStore.getState().addView(spec);
    render(<NoWebGpu viewId={spec.id} reason="no-adapter" />);
    expect(screen.getByText("The 3D view cannot run here")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open Map 2D" }));
    const view = useWorkspaceStore.getState().views[spec.id];
    expect(view).toMatchObject({ kind: "map2d", title: "Scene", id: spec.id });
    expect(view?.encodings.x?.field).toBe("robot_pose.pose.position.x");
  });

  it("answers a PNG export with nothing drawn", async () => {
    render(<NoWebGpu viewId="v" reason="no-adapter" />);
    await expect(getViewHandle("v")?.toPng()).rejects.toBeInstanceOf(NothingDrawnError);
  });

  it("has a different text per reason", () => {
    const texts = REASONS.map((reason) => {
      const view = render(<NoWebGpu viewId="v" reason={reason} />);
      const text = view.container.textContent;
      view.unmount();
      return text;
    });
    expect(new Set(texts).size).toBe(REASONS.length);
    expect(texts[0]).toContain("ssh -L 8080:localhost:8080");
  });
});
