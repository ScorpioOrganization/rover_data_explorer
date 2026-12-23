import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Region } from "../app/regions";
import { useSessionStore } from "../app/stores/sessionStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import i18n from "../i18n";
import type { SessionSchema } from "../model/generated/SessionSchema";
import type { TopicNote } from "../model/generated/TopicNote";
import { makeSchemaContext } from "../model/schemaContext";
import { specFieldRefs } from "../model/viewSpec";
import { testSchema } from "../test/fixtures/schema";
import { DataTree } from "./DataTree";
import { FIELD_MIME, hasFieldDrag, readFieldDrag, setFieldDrag } from "./drag";
import "./register";
import "../views/timeseries/register";

const initialSession = useSessionStore.getState();
const initialWs = useWorkspaceStore.getState();

function openSession(schema: SessionSchema) {
  useSessionStore.setState({ key: schema.session_key, schema, ctx: makeSchemaContext(schema) });
}

function withNotes(entry: string, notes: TopicNote[], extra = {}): SessionSchema {
  return {
    ...testSchema,
    topics: testSchema.topics.map((t) => (t.entry === entry ? { ...t, notes, ...extra } : t)),
  };
}

beforeEach(() => {
  useSessionStore.setState(initialSession, true);
  useWorkspaceStore.setState(initialWs, true);
  openSession(testSchema);
});

const row = (name: RegExp | string) => screen.getByRole("treeitem", { name });
const expand = (name: RegExp | string) => fireEvent.click(row(name));

describe("DataTree", () => {
  it("is the datatree region", () => {
    render(<Region id="datatree" />);
    expect(screen.getByRole("tree")).toBeInTheDocument();
  });

  it("says when no session is open", () => {
    useSessionStore.setState({ key: null, schema: null, ctx: null });
    render(<DataTree />);
    expect(screen.getByText(i18n.t("datatree.noSession"))).toBeInTheDocument();
  });

  it("has a help popover for panel.datatree in the title bar", () => {
    render(<DataTree />);
    fireEvent.click(screen.getByRole("button", { name: i18n.t("ui.help.open") }));
    expect(screen.getByText(i18n.t("help.panel_datatree.title"))).toBeInTheDocument();
  });

  it("shows rate or on change", () => {
    render(<DataTree />);
    expect(row(/vesc1_current/)).toHaveTextContent("2.0 Hz");
    expect(row(/autonomy_manager_state/)).toHaveTextContent("on change");
  });

  it("shows entry, short type, record count and unknown type", () => {
    const schema = withNotes("vesc1_current", [], { full_type: null, short_type: null });
    openSession(schema);
    render(<DataTree />);
    expect(row(/robot_pose/)).toHaveTextContent("PoseStamped");
    expect(row(/robot_pose/)).toHaveTextContent("6000 records");
    expect(row(/vesc1_current/)).toHaveTextContent(i18n.t("datatree.unknownType"));
    expect(row(/path_planner_cancel_path/)).toHaveTextContent("0 records");
    expect(row(/autonomy_manager_state/)).toHaveTextContent("5 records");
  });

  it("every topic row has its name with the full name as title, before the badges", () => {
    render(<DataTree />);
    const rows = screen
      .getAllByRole("treeitem")
      .filter((r) => r.getAttribute("data-kind") === "topic");
    expect(rows).toHaveLength(testSchema.topics.length);
    for (const topic of testSchema.topics) {
      const r = rows.find((x) => x.textContent?.startsWith(topic.entry));
      if (!r) throw new Error(`no row for ${topic.entry}`);
      const name = r.querySelector(".rde-tree-label");
      expect(name).toHaveTextContent(topic.entry);
      expect(name).toHaveAttribute("title", topic.entry);
      // type, record count and rate sit in one box after the name, which gives way first
      const badges = r.querySelector(".rde-tree-badges");
      expect(badges).not.toBeNull();
      expect(name?.compareDocumentPosition(badges as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(badges?.querySelector(".rde-tree-type")).not.toBeNull();
      expect(badges?.querySelectorAll(".rde-tree-meta")).toHaveLength(2);
    }
  });

  it("lets the name win the row width in the stylesheet", () => {
    const css = readFileSync(join(import.meta.dirname, "datatree.css"), "utf8");
    const rule = (selector: string) => {
      const m = new RegExp(`(^|\\n)${selector.replace(/[.[\]"=]/g, "\\$&")} \\{([^}]*)\\}`).exec(
        css,
      );
      if (!m) throw new Error(`no rule ${selector}`);
      return m[2] ?? "";
    };
    // the name keeps its content width and shrinks only when it alone is wider than the row
    expect(rule(".rde-tree-label")).toMatch(/flex: 0 1 auto;/);
    expect(rule(".rde-tree-label")).toMatch(/min-width: 0;/);
    expect(rule(".rde-tree-label")).toMatch(/text-overflow: ellipsis;/);
    // the badges get only the space left (basis 0) and hide whole badges that do not fit
    expect(rule(".rde-tree-badges")).toMatch(/flex: 1 1 0;/);
    expect(rule(".rde-tree-badges")).toMatch(/min-width: 0;/);
    expect(rule(".rde-tree-badges")).toMatch(/overflow: hidden;/);
    expect(rule(".rde-tree-badges")).toMatch(/flex-wrap: wrap;/);
    // a badge alone wider than that space is cut at its end with an ellipsis, never at its start
    expect(rule(".rde-tree-badges")).toMatch(/justify-content: safe flex-end;/);
    expect(rule(".rde-tree-type,\n.rde-tree-meta")).toMatch(/min-width: 0;/);
    expect(rule(".rde-tree-type,\n.rde-tree-meta")).toMatch(/text-overflow: ellipsis;/);
  });

  it("lists a topic without records last and dimmed, still selectable", () => {
    const base = testSchema.topics[0]!;
    openSession({
      ...testSchema,
      topics: [
        { ...base, entry: "a_topic", count: 5 },
        { ...base, entry: "b_empty", count: 0, short_type: null, full_type: null },
        { ...base, entry: "c_topic", count: 7 },
      ],
    });
    render(<DataTree />);
    const topics = screen
      .getAllByRole("treeitem")
      .filter((r) => r.getAttribute("data-kind") === "topic");
    expect(topics.map((r) => r.getAttribute("title") ?? r.textContent)).toEqual([
      expect.stringContaining("a_topic"),
      expect.stringContaining("c_topic"),
      expect.stringContaining("b_empty"),
    ]);
    expect(row(/b_empty/)).toHaveAttribute("data-empty", "true");
    expect(row(/b_empty/)).toHaveTextContent(i18n.t("datatree.unknownType"));
    expect(row(/a_topic/)).not.toHaveAttribute("data-empty");
    // still opens and its fields are still there
    expand(/b_empty/);
    expect(row(/b_empty/)).toHaveAttribute("aria-expanded", "true");
  });

  it("draws a topic without records with the muted text colour", () => {
    const css = readFileSync(join(import.meta.dirname, "datatree.css"), "utf8");
    expect(css).toMatch(
      /\.rde-tree-row\[data-empty="true"\] \{[^}]*color: var\(--rde-text-muted\);/,
    );
    const theme = readFileSync(join(import.meta.dirname, "../app/theme.css"), "utf8");
    expect(theme).toMatch(/--rde-text-muted: #[0-9a-f]{6};/);
    // its small badges drop the 0.7 opacity: muted and faded would be below AA (4.5:1)
    expect(css).toMatch(
      /\.rde-tree-row\[data-empty="true"\] \.rde-tree-type,\n\.rde-tree-row\[data-empty="true"\] \.rde-tree-meta \{[^}]*opacity: 1;/,
    );
  });

  it("uses the singular for one record", () => {
    openSession({
      ...testSchema,
      topics: testSchema.topics.map((t) => (t.entry === "vesc1_current" ? { ...t, count: 1 } : t)),
    });
    render(<DataTree />);
    expect(row(/vesc1_current/)).toHaveTextContent(/1 record(?!s)/);
  });

  it("shows unit and enum badges", () => {
    render(<DataTree />);
    expand(/vesc1_current/);
    expect(row(/^data/)).toHaveTextContent("A");
    expect(within(row(/^data/)).getByText("A")).toHaveClass("rde-badge-unit");
    expand(/autonomy_manager_state/);
    const badge = within(row(/^state/)).getByText(i18n.t("datatree.enumBadge"));
    expect(badge.title).toContain("2 HALT");
    expect(badge.title).toContain("0 IDLE");
  });

  it("opens topics, groups and child tables", () => {
    render(<DataTree />);
    expand(/robot_pose/);
    expand(/^pose/);
    expand(/^position/);
    expect(row(/^x/)).toBeInTheDocument();
    expand(/rover_can_driver_devices_status/);
    expand(/data\[\]/);
    expect(row(/^device_name/)).toBeInTheDocument();
    fireEvent.click(row(/^position/));
    expect(screen.queryByRole("treeitem", { name: /^x/ })).toBeNull();
  });

  it("filters while typing and opens the matches", () => {
    render(<DataTree />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "restart" } });
    expect(row(/^restart_counter/)).toBeInTheDocument();
    expect(screen.queryByRole("treeitem", { name: /vesc1_current/ })).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.getByText(i18n.t("datatree.noMatch"))).toBeInTheDocument();
  });

  it("Ctrl+K focuses the search and Escape clears it", () => {
    render(<DataTree />);
    const box = screen.getByRole("searchbox");
    expect(box).not.toHaveFocus();
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: "pose" } });
    fireEvent.keyDown(box, { key: "Escape" });
    expect(box).toHaveValue("");
    // from inside the field too
    fireEvent.keyDown(box, { key: "k", ctrlKey: true });
    expect(box).toHaveFocus();
  });

  it("drag sets the rde field MIME type", () => {
    render(<DataTree />);
    expand(/vesc1_current/);
    const data: Record<string, string> = {};
    const dataTransfer = {
      setData: (k: string, v: string) => (data[k] = v),
      getData: (k: string) => data[k] ?? "",
      effectAllowed: "",
    };
    fireEvent.dragStart(row(/^data/), { dataTransfer });
    expect(data["application/x-rde-field"]).toBe('{"field":"vesc1_current.data"}');
    expect(FIELD_MIME).toBe("application/x-rde-field");
    expect(dataTransfer.effectAllowed).toBe("copy");
  });

  it("drags Time", () => {
    render(<DataTree />);
    const setData = vi.fn();
    fireEvent.dragStart(row(/^Time/), { dataTransfer: { setData } });
    expect(setData).toHaveBeenCalledWith(FIELD_MIME, '{"field":"@time"}');
  });

  it("double click adds to the selected view", () => {
    render(<DataTree />);
    expand(/vesc1_current/);
    fireEvent.doubleClick(row(/^data/));
    const views = Object.values(useWorkspaceStore.getState().views);
    expect(views).toHaveLength(1);
    expect(specFieldRefs(views[0]!)).toContain("vesc1_current.data");
  });

  it("double click on a list of numbers adds its element [0], a list of texts is refused", () => {
    document.querySelector(".rde-toasts")?.remove();
    render(<DataTree />);
    expand(/joint_states/);
    fireEvent.doubleClick(row(/^position/));
    const views = () => Object.values(useWorkspaceStore.getState().views);
    expect(views()).toHaveLength(1);
    expect(views()[0]!.encodings.y.map((e) => e.field)).toEqual(["joint_states.position[0]"]);
    fireEvent.doubleClick(row(/^name/));
    expect(views()[0]!.encodings.y.map((e) => e.field)).toEqual(["joint_states.position[0]"]);
    expect(screen.getByText(i18n.t("timeseries.refuse.notNumeric"))).toBeInTheDocument();
  });

  it("Enter adds the focused field", () => {
    render(<DataTree />);
    expand(/vesc1_current/);
    fireEvent.keyDown(row(/^data/), { key: "Enter" });
    const views = Object.values(useWorkspaceStore.getState().views);
    expect(specFieldRefs(views[0]!)).toContain("vesc1_current.data");
  });
});

describe("drag helpers", () => {
  it("hasFieldDrag looks at the types of the drag", () => {
    const e = (types: string[]) => ({ dataTransfer: { types } }) as unknown as React.DragEvent;
    expect(hasFieldDrag(e([FIELD_MIME, "text/plain"]))).toBe(true);
    expect(hasFieldDrag(e(["Files"]))).toBe(false);
    expect(hasFieldDrag(e([]))).toBe(false);
  });
  const make = (raw: string) =>
    ({ dataTransfer: { getData: () => raw, setData: vi.fn() } }) as unknown as React.DragEvent;
  it("reads what it wrote", () => {
    const store: Record<string, string> = {};
    const e = {
      dataTransfer: { setData: (k: string, v: string) => (store[k] = v), effectAllowed: "" },
    } as unknown as React.DragEvent;
    setFieldDrag(e, "a.b");
    expect(readFieldDrag(make(store[FIELD_MIME]!))).toBe("a.b");
  });
  it("ignores other drags", () => {
    expect(readFieldDrag(make(""))).toBeNull();
    expect(readFieldDrag(make("nonsense"))).toBeNull();
    expect(readFieldDrag(make('{"x":1}'))).toBeNull();
  });
});

describe("topic notes", () => {
  const periodic: TopicNote = {
    code: "timing_periodic",
    params: { median_interval_s: 0.5, hold_s: 1.25, decided_by: "data" },
  };

  const openNotes = (entry: string) =>
    fireEvent.click(screen.getByRole("button", { name: i18n.t("datatree.notes.open", { entry }) }));

  it("lists timing class and hold", () => {
    openSession(withNotes("vesc1_current", [periodic]));
    render(<DataTree />);
    openNotes("vesc1_current");
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(/periodic/i);
    expect(dialog).toHaveTextContent("0.5 s");
    expect(dialog).toHaveTextContent("1.25 s");
    expect(dialog).toHaveTextContent("the data");
  });

  it("keeps the topic open state when the popover is clicked", () => {
    openSession(withNotes("vesc1_current", [periodic]));
    render(<DataTree />);
    expand(/vesc1_current/);
    expect(row(/vesc1_current/)).toHaveAttribute("aria-expanded", "true");
    openNotes("vesc1_current");
    const dialog = screen.getByRole("dialog");
    fireEvent.click(dialog);
    fireEvent.click(within(dialog).getByRole("heading"));
    fireEvent.click(within(dialog).getAllByRole("listitem")[0]!);
    fireEvent.doubleClick(dialog);
    expect(row(/vesc1_current/)).toHaveAttribute("aria-expanded", "true");
  });

  it("shows every note with its params", () => {
    openSession(
      withNotes("vesc1_current", [
        periodic,
        { code: "extra_fields", params: { paths: ["a.b", "c"], path_count: 2, count: 7 } },
        { code: "late_field_not_stored", params: { path: "x.y", count: 3, infer_rows: 100 } },
      ]),
    );
    render(<DataTree />);
    openNotes("vesc1_current");
    const items = within(screen.getByRole("dialog")).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveTextContent("7 messages");
    expect(items[1]).toHaveTextContent("a.b, c");
    expect(items[2]).toHaveTextContent("x.y");
    expect(items[2]).toHaveTextContent("3 messages");
    expect(items[2]).toHaveTextContent("100");
  });

  it("uses the singular for one message in a note", () => {
    openSession(withNotes("vesc1_current", [{ code: "value_did_not_fit", params: { count: 1 } }]));
    render(<DataTree />);
    openNotes("vesc1_current");
    expect(screen.getByRole("dialog")).toHaveTextContent(/1 message(?!s)/);
  });

  it("translates every note code", () => {
    const codes = [
      "receive_time_resolution",
      "type_by_field_set",
      "type_inferred",
      "recorder_deserialization_failed",
      "value_did_not_fit",
      "late_field_not_stored",
      "extra_fields",
      "timing_periodic",
      "timing_on_change",
      "stamp_other_clock",
    ];
    for (const code of codes) {
      expect(i18n.exists(`topics.note.${code}`, { count: 2 }), code).toBe(true);
    }
    openSession(
      withNotes(
        "vesc1_current",
        codes.map((code) => ({ code, params: {} })),
      ),
    );
    render(<DataTree />);
    openNotes("vesc1_current");
    expect(screen.getByRole("dialog").textContent).not.toContain("topics.note");
    expect(screen.getByRole("dialog").textContent).not.toContain("datatree.notes.unknown");
  });

  it("shows an unknown code without a catalog entry as such", () => {
    openSession(withNotes("vesc1_current", [{ code: "from_the_future", params: {} }]));
    render(<DataTree />);
    openNotes("vesc1_current");
    expect(screen.getByRole("dialog")).toHaveTextContent("from_the_future");
  });

  it("has the notes icon on every topic, warn colour only for notable notes", () => {
    openSession(
      withNotes("vesc1_current", [
        { code: "receive_time_resolution", params: { resolution_ms: 100 } },
        periodic,
      ]),
    );
    const { rerender } = render(<DataTree />);
    const button = (entry: string) =>
      screen.getByRole("button", { name: i18n.t("datatree.notes.open", { entry }) });
    expect(button("vesc1_current")).not.toHaveAttribute("data-warn");
    expect(button("robot_pose")).not.toHaveAttribute("data-warn");

    act(() =>
      openSession(
        withNotes("vesc1_current", [{ code: "value_did_not_fit", params: { count: 2 } }]),
      ),
    );
    rerender(<DataTree />);
    expect(button("vesc1_current")).toHaveAttribute("data-warn", "true");

    act(() => openSession(withNotes("vesc1_current", [], { full_type: null })));
    rerender(<DataTree />);
    expect(button("vesc1_current")).toHaveAttribute("data-warn", "true");
    fireEvent.click(button("vesc1_current"));
    expect(screen.getByRole("dialog")).toHaveTextContent(i18n.t("datatree.notes.unknownType"));
  });
});

describe("derived topics", () => {
  it("a table derived from the voxel map is not a topic of unknown type", () => {
    const note = { code: "derived_from_voxel_map", params: { entry: "voxels" } };
    openSession(withNotes("vesc1_current", [note], { full_type: null, short_type: null }));
    render(<DataTree />);
    expect(row(/vesc1_current/)).toHaveTextContent(i18n.t("datatree.derived"));
    expect(row(/vesc1_current/)).not.toHaveTextContent(i18n.t("datatree.unknownType"));
    const button = screen.getByRole("button", {
      name: i18n.t("datatree.notes.open", { entry: "vesc1_current" }),
    });
    expect(button).not.toHaveAttribute("data-warn");
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent(i18n.t("topics.note.derived_from_voxel_map", note.params));
    expect(dialog).not.toHaveTextContent(i18n.t("datatree.notes.unknownType"));
  });
});

describe("DataTree keyboard and search (M3.31)", () => {
  it("ArrowDown moves focus to the next tree row and Tab leaves the tree", () => {
    render(<DataTree />);
    const rows = screen.getAllByRole("treeitem");
    // one Tab stop: only the first row is in the Tab order
    expect(rows.filter((r) => r.tabIndex === 0)).toEqual([rows[0]]);
    act(() => rows[0]!.focus());
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    expect(rows[1]!.tabIndex).toBe(0);
    expect(rows[0]!.tabIndex).toBe(-1);
    fireEvent.keyDown(rows[1]!, { key: "ArrowUp" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0]!, { key: "End" });
    const all = screen.getAllByRole("treeitem");
    expect(all[all.length - 1]).toHaveFocus();
    fireEvent.keyDown(all[all.length - 1]!, { key: "Home" });
    expect(all[0]).toHaveFocus();
  });

  it("ArrowRight opens a branch then enters it, ArrowLeft goes back to the parent", () => {
    render(<DataTree />);
    const topic = row(/vesc1_current/);
    act(() => topic.focus());
    fireEvent.keyDown(topic, { key: "ArrowRight" });
    expect(topic).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(topic, { key: "ArrowRight" });
    expect(row(/^data/)).toHaveFocus();
    fireEvent.keyDown(row(/^data/), { key: "ArrowLeft" });
    expect(topic).toHaveFocus();
    fireEvent.keyDown(topic, { key: "ArrowLeft" });
    expect(topic).toHaveAttribute("aria-expanded", "false");
  });

  it("a branch click during search toggles it", () => {
    render(<DataTree />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "restart" } });
    expect(row(/^restart_counter/)).toBeInTheDocument();
    const topic = screen
      .getAllByRole("treeitem", { expanded: true })
      .find((r) => r.getAttribute("data-kind") === "topic")!;
    fireEvent.click(topic);
    expect(topic).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("treeitem", { name: /^restart_counter/ })).toBeNull();
    fireEvent.click(topic);
    expect(row(/^restart_counter/)).toBeInTheDocument();
  });

  it("the Time node matches its translated name", async () => {
    await i18n.changeLanguage("cimode");
    try {
      render(<DataTree />);
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: "datatree.time" } });
      expect(screen.getAllByRole("treeitem", { name: /datatree\.time/ })).toHaveLength(1);
    } finally {
      await i18n.changeLanguage("en");
    }
  });

  it("the element input adds field[3]", () => {
    render(<DataTree />);
    expand(/joint_states/);
    const input = within(row(/^position/)).getByRole("spinbutton", {
      name: i18n.t("datatree.element"),
    });
    expect(input).toHaveValue(0);
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.doubleClick(row(/^position/));
    const views = () => Object.values(useWorkspaceStore.getState().views);
    expect(views()[0]!.encodings.y.map((e) => e.field)).toEqual(["joint_states.position[3]"]);
    fireEvent.keyDown(row(/^velocity/), { key: "Enter" });
    expect(views()[0]!.encodings.y.map((e) => e.field)).toContain("joint_states.velocity[0]");
    const data: Record<string, string> = {};
    const dataTransfer = { setData: (k: string, v: string) => (data[k] = v), effectAllowed: "" };
    fireEvent.dragStart(row(/^position/), { dataTransfer });
    expect(data[FIELD_MIME]).toBe('{"field":"joint_states.position[3]"}');
    // a list of texts and a plain number have no element input
    expect(within(row(/^name/)).queryByRole("spinbutton")).toBeNull();
  });

  it("Tab leaves the tree: one tabbable element, the notes button only on the Tab stop row", () => {
    openSession(
      withNotes("vesc1_current", [
        { code: "late_field_not_stored", params: { path: "x.y", count: 3, infer_rows: 100 } },
      ]),
    );
    render(<DataTree />);
    const tabbable = () =>
      Array.from(
        screen.getByRole("tree").querySelectorAll<HTMLElement>("button, input, [tabindex]"),
      ).filter((el) => el.tabIndex >= 0);
    expect(tabbable()).toEqual([screen.getAllByRole("treeitem")[0]]);
    const topic = row(/vesc1_current/);
    act(() => topic.focus());
    expect(tabbable()).toEqual([topic, within(topic).getByRole("button")]);
  });

  it("leaves Alt+Arrow and Ctrl+Home to the browser", () => {
    render(<DataTree />);
    const first = screen.getAllByRole("treeitem")[0]!;
    act(() => first.focus());
    expect(fireEvent.keyDown(first, { key: "ArrowLeft", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(first, { key: "End", ctrlKey: true })).toBe(true);
    expect(first).toHaveFocus();
  });

  it("a huge element number is not added as an exponent", () => {
    render(<DataTree />);
    expand(/joint_states/);
    const input = within(row(/^position/)).getByRole("spinbutton");
    fireEvent.change(input, { target: { value: "1000000000000000000000" } });
    fireEvent.doubleClick(row(/^position/));
    const field = Object.values(useWorkspaceStore.getState().views)[0]!.encodings.y[0]!.field;
    expect(field).toMatch(/^joint_states\.position\[\d+\]$/);
  });
});
