import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../app/plugins";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { createQueryClient } from "../../data/queryClient";
import type { Condition } from "../../model/generated/Condition";
import { makeSchemaContext } from "../../model/schemaContext";
import { sessionWindow } from "../../model/time";
import { mockCanvas } from "../../test/canvas";
import { mockFetch } from "../../test/fetchMock";
import { voxelSchema } from "../../test/voxels";
import { TEST_SCHEMA } from "../../views/common2d/testSchema";
import { GuidedSetupDialog } from "./GuidedSetupDialog";

const KEY = TEST_SCHEMA.session_key;
const QUERY = `/api/v1/sessions/${KEY}/query`;
const PING = "ping_2_4_ghz.data";
const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

function openSession(entries?: string[]) {
  const topics = TEST_SCHEMA.topics.filter((t) => entries?.includes(t.entry) ?? true);
  const schema = { ...TEST_SCHEMA, topics };
  useSessionStore.setState({ key: KEY, schema, ctx: makeSchemaContext(schema) });
}

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  openSession();
  useTimeStore.getState().init(sessionWindow(TEST_SCHEMA.start_ns, TEST_SCHEMA.end_ns));
  mockCanvas(480, 280);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function show() {
  const { calls } = mockFetch({});
  const onClose = vi.fn();
  render(
    <QueryClientProvider client={createQueryClient()}>
      <GuidedSetupDialog open onClose={onClose} />
    </QueryClientProvider>,
  );
  return { calls, onClose };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => fireEvent.click(button(name));
const pick = (field: string, group?: string) => {
  const scope = group ? within(screen.getByRole("group", { name: group })) : screen;
  fireEvent.click(
    scope.getByRole("option", { name: new RegExp(`^${field.replace(/\./g, "\\.")}`) }),
  );
};
const views = () => Object.values(useWorkspaceStore.getState().views);

describe("GuidedSetupDialog", () => {
  it("3D map skips the fields step and creates a 3D view", () => {
    const schema = voxelSchema("voxels_a");
    useSessionStore.setState({ key: KEY, schema, ctx: makeSchemaContext(schema) });
    show();
    click(/3D map/);
    expect(screen.getByText("Step 2 of 3")).toBeInTheDocument();
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent("voxels_a");
    click("Back");
    expect(screen.getByText("Step 1 of 3")).toBeInTheDocument();
    click(/3D map/);
    click("Next");
    click("Create view");
    expect(views().map((v) => [v.kind, v.align?.base])).toEqual([["scene3d", "voxels_a"]]);
  });

  it("over position is disabled without a position topic", () => {
    openSession(["path_planner_path", "ping_2_4_ghz"]);
    show();
    expect(button(/Value over position/)).toBeDisabled();
    expect(button(/Value over position/)).toHaveTextContent(/no topic with a position/i);
    expect(button(/Value over time/)).toBeEnabled();
  });

  it("a goal without a fitting field is disabled", () => {
    openSession(["ping_2_4_ghz"]);
    show();
    expect(button(/Events and states/)).toBeDisabled();
  });

  it("asks for fields before it goes on", () => {
    show();
    click(/Value over time/);
    expect(button("Next")).toBeDisabled();
    pick(PING);
    pick("vesc1_current.data");
    expect(button("Next")).toBeEnabled();
    // both are listed, and one can be removed again
    const chosen = screen.getByRole("list", { name: "Chosen fields" });
    expect(within(chosen).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(within(chosen).getAllByRole("button", { name: "Remove" })[0] as HTMLElement);
    expect(within(chosen).getAllByRole("listitem")).toHaveLength(1);
    expect(chosen).toHaveTextContent("vesc1_current.data");
  });

  it("Escape in the search clears it; the next one closes the setup", () => {
    const { onClose } = show();
    click(/Value over time/);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "vesc" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("the picker offers only the fields of the goal", () => {
    show();
    click(/Events and states/);
    expect(screen.queryByRole("option", { name: new RegExp(PING) })).toBeNull();
    expect(screen.getByRole("option", { name: /errors_counter/ })).toBeInTheDocument();
  });

  it("another goal starts with no fields", () => {
    show();
    click(/Value over time/);
    pick(PING);
    click("Back");
    click(/Distribution/);
    expect(button("Next")).toBeDisabled();
  });

  it("the summary follows its options", () => {
    show();
    click(/Value over position/);
    pick(PING);
    click("Next");
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent(
      "Heatmap of ping_2_4_ghz.data (mean per 2 m cell) on robot_pose",
    );
    fireEvent.change(screen.getByRole("combobox", { name: "Value per cell" }), {
      target: { value: "max" },
    });
    fireEvent.change(screen.getByRole("spinbutton", { name: "Cell size (m)" }), {
      target: { value: "5" },
    });
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent("(max per 5 m cell)");
    fireEvent.change(screen.getByRole("combobox", { name: "Show as" }), {
      target: { value: "path" },
    });
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent(
      "Path of robot_pose coloured by ping_2_4_ghz.data",
    );
    expect(screen.queryByRole("combobox", { name: "Value per cell" })).toBeNull();
  });

  it("preview renders the chosen view type with the window and the conditions", async () => {
    const condition: Condition = {
      id: "c1",
      expr: { type: "compare", field: PING, op: ">", value: 10 },
      min_duration_s: null,
      mode: "only",
      enabled: true,
    };
    useWorkspaceStore.setState({ conditions: [condition] });
    const { calls } = show();
    click(/Distribution/);
    pick(PING);
    click("Next");
    click("Next");
    const preview = screen.getByTestId("wizard-preview");
    expect(preview).toHaveAttribute("data-kind", "histogram");
    // a picture of the view: no mouse or key changes the window, playhead or conditions
    expect(preview).toHaveAttribute("inert");
    await waitFor(() => expect(calls.some((c) => c.path === QUERY)).toBe(true));
    expect(calls.find((c) => c.path === QUERY)?.body).toMatchObject({
      view: { kind: "histogram", encodings: { x: { field: PING } } },
      window: useTimeStore.getState().window,
      conditions: [condition],
    });
    expect(views()).toEqual([]);
  });

  it("Create adds and selects the view", () => {
    const { onClose } = show();
    click(/Compare two values/);
    pick(PING, "X");
    expect(button("Next")).toBeDisabled();
    pick("vesc1_current.data", "Y");
    click("Next");
    click("Next");
    click("Create view");
    expect(views()).toHaveLength(1);
    const [view] = views();
    expect(view?.kind).toBe("scatter");
    expect(view?.title).toBe("vesc1_current.data against ping_2_4_ghz.data");
    expect(useWorkspaceStore.getState().selectedViewId).toBe(view?.id);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("compare needs a topic: Time on both axes is nothing to draw", () => {
    show();
    click(/Compare two values/);
    pick("Time", "X");
    pick("Time", "Y");
    expect(button("Next")).toBeDisabled();
  });

  it("the title can be changed, and is automatic for a time series", () => {
    show();
    click(/Value over time/);
    pick(PING);
    click("Next");
    click("Next");
    const title = screen.getByRole("textbox", { name: "Title" });
    expect(title).toHaveValue("");
    fireEvent.change(title, { target: { value: " Ping of the base " } });
    click("Create view");
    expect(views()[0]?.title).toBe("Ping of the base");
  });

  it("Back keeps the answers and a typed title", () => {
    show();
    click(/Distribution/);
    pick(PING);
    click("Next");
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "5" } });
    click("Next");
    fireEvent.change(screen.getByRole("textbox", { name: "Title" }), {
      target: { value: "My pings" },
    });
    click("Back");
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent("(bins of 5 ms)");
    click("Next");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue("My pings");
    // a title that was not typed follows the answers, and the width was for the other field
    click("Back");
    click("Back");
    pick("vesc1_current.data");
    click("Next");
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent("(automatic bins)");
  });

  it("a suggested title follows the answers", () => {
    show();
    click(/Distribution/);
    pick(PING);
    click("Next");
    click("Next");
    click("Back");
    click("Back");
    pick("vesc1_current.data");
    click("Next");
    click("Next");
    expect(screen.getByRole("textbox", { name: "Title" })).toHaveValue(
      "Distribution of vesc1_current.data",
    );
  });

  it("each step moves the focus to its heading", () => {
    show();
    click(/Distribution/);
    expect(screen.getByRole("heading", { name: "Choose the data" })).toHaveFocus();
  });

  it("the position can come from another topic", () => {
    show();
    click(/Value over position/);
    pick(PING);
    fireEvent.change(screen.getByRole("combobox", { name: "Position from" }), {
      target: { value: "path_planner_set_goal" },
    });
    click("Next");
    expect(screen.getByTestId("wizard-sentence")).toHaveTextContent("on path_planner_set_goal");
  });

  it("a table asks for a topic", () => {
    show();
    click(/^Table/);
    fireEvent.change(screen.getByRole("combobox", { name: "Topic" }), {
      target: { value: "errors_counter" },
    });
    click("Next");
    click("Next");
    click("Create view");
    expect(views()[0]?.encodings.y.map((e) => e.field)).toEqual(["errors_counter.data"]);
  });

  it("closed or without a session it shows nothing", () => {
    const { rerender } = render(<GuidedSetupDialog open={false} onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    useSessionStore.setState({ key: null, schema: null, ctx: null });
    rerender(<GuidedSetupDialog open onClose={() => {}} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("starts again at the goals when it is opened again", () => {
    mockFetch({});
    const client = createQueryClient();
    const at = (open: boolean) => (
      <QueryClientProvider client={client}>
        <GuidedSetupDialog open={open} onClose={() => {}} />
      </QueryClientProvider>
    );
    const { rerender } = render(at(true));
    click(/Value over time/);
    rerender(at(false));
    rerender(at(true));
    expect(button(/Value over time/)).toBeInTheDocument();
  });
});
