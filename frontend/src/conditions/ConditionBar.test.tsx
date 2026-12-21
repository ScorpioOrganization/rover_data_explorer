import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { createQueryClient } from "../data/queryClient";
import i18n from "../i18n";
import type { Condition } from "../model/generated/Condition";
import type { ConditionsRequest } from "../model/generated/ConditionsRequest";
import { makeSchemaContext } from "../model/schemaContext";
import { apiErrorResponse, mockFetch, type FetchCall } from "../test/fetchMock";
import { S0, at, testSchema } from "../test/fixtures/schema";
import { ConditionBar } from "./ConditionBar";

const KEY = testSchema.session_key;
const CONDITIONS = `POST /api/v1/sessions/${KEY}/conditions`;
const t = (k: string) => i18n.t(k);
const iv = (a: number, b: number) => ({ t0_ns: at(a), t1_ns: at(b) });

function halt(id = "c1", value: string = "HALT"): Condition {
  return {
    id,
    expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value },
    min_duration_s: null,
    mode: "highlight",
    enabled: true,
  };
}

const initial = {
  session: useSessionStore.getState(),
  time: useTimeStore.getState(),
  workspace: useWorkspaceStore.getState(),
};

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useWorkspaceStore.setState(initial.workspace, true);
  useSessionStore.setState({ key: KEY, schema: testSchema, ctx: makeSchemaContext(testSchema) });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) }, null);
});

/** Answers every condition with `intervals`, plus @keep and @highlight. */
function answer(intervals: Record<string, { t0_ns: number; t1_ns: number }[]>) {
  return (call: FetchCall) => {
    const body = call.body as ConditionsRequest;
    return Response.json([
      ...body.conditions.map((c) => ({ id: c.id, intervals: intervals[c.id] ?? [] })),
      { id: "@keep", intervals: [iv(0, 600)] },
      { id: "@highlight", intervals: [] },
    ]);
  };
}

function renderBar() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <ConditionBar />
    </QueryClientProvider>,
  );
}

const chip = (id: string) => screen.getByTestId(`condition-${id}`);

describe("ConditionBar", () => {
  it("Escape in the field search of the form clears it and keeps the form", () => {
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: t("conditions.add") }));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "vesc" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(screen.getByTestId("condition-form")).toBeInTheDocument();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.queryByTestId("condition-form")).toBeNull();
  });

  it("a chip has its whole text as title, with the reason when it failed", () => {
    // no such topic
    const broken: Condition = {
      ...halt("c2"),
      expr: { type: "compare", field: "gone.data", op: "==", value: 1 },
    };
    useWorkspaceStore.setState({ conditions: [halt(), broken] });
    renderBar();
    const titleOf = (id: string) =>
      within(screen.getByTestId(`condition-${id}`))
        .getByRole("button", { name: /^Edit/ })
        .closest("[title]")
        ?.getAttribute("title");
    expect(titleOf("c1")).toMatch(/HALT/);
    expect(titleOf("c2")).toMatch(/^gone\.data .*\n\S/);
  });

  it("shows interval count and total length", async () => {
    useWorkspaceStore.setState({ conditions: [halt()] });
    mockFetch({ [CONDITIONS]: answer({ c1: [iv(10, 70), iv(100, 130)] }) });
    renderBar();
    expect(within(chip("c1")).getByText("autonomy_manager_state.state == HALT")).toBeVisible();
    await waitFor(() => expect(within(chip("c1")).getByText("2 intervals, 1:30")).toBeVisible());
  });

  it("uses the singular for one interval", async () => {
    useWorkspaceStore.setState({ conditions: [halt()] });
    mockFetch({ [CONDITIONS]: answer({ c1: [iv(10, 15)] }) });
    renderBar();
    await waitFor(() => expect(within(chip("c1")).getByText("1 interval, 0:05")).toBeVisible());
  });

  it("changes the mode from the chip", async () => {
    useWorkspaceStore.setState({ conditions: [halt()] });
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    fireEvent.change(
      within(chip("c1")).getByRole("combobox", { name: t("conditions.mode.label") }),
      {
        target: { value: "only" },
      },
    );
    expect(useWorkspaceStore.getState().conditions[0]?.mode).toBe("only");
    expect(useWorkspaceStore.getState().dirty).toBe(true);
  });

  it("disabling a chip keeps it but stops evaluation", async () => {
    useWorkspaceStore.setState({ conditions: [halt("c1"), halt("c2")] });
    const { calls } = mockFetch({ [CONDITIONS]: answer({ c1: [iv(10, 20)] }) });
    renderBar();
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(within(chip("c1")).getByRole("switch"));
    expect(useWorkspaceStore.getState().conditions[0]?.enabled).toBe(false);
    expect(chip("c1")).toBeInTheDocument();
    await waitFor(() => expect(calls).toHaveLength(2));
    const sent = (calls[1]!.body as ConditionsRequest).conditions.map((c) => c.id);
    expect(sent).toEqual(["c2"]);
    // no count for a condition that is not evaluated
    expect(within(chip("c1")).queryByText(/interval/)).toBeNull();
  });

  it("a condition with an error is red and names the reason, the other chips keep their counts", async () => {
    useWorkspaceStore.setState({ conditions: [halt("c1"), halt("c2"), halt("c3")] });
    mockFetch({
      [CONDITIONS]: () =>
        Response.json([
          { id: "c1", intervals: [], error: { code: "unknown_field", message: "backend text" } },
          { id: "c2", intervals: [iv(10, 20)] },
          { id: "c3", intervals: [], error: { code: "brand_new", message: "backend text" } },
        ]),
    });
    renderBar();
    await waitFor(() => expect(within(chip("c2")).getByText("1 interval, 0:10")).toBeVisible());
    const reason = t("errors.unknown_field");
    expect(chip("c1")).toHaveAttribute("data-error", "unknown_field");
    expect(chip("c1")).toHaveAttribute("title", reason);
    expect(chip("c1")).toHaveAccessibleName(`autonomy_manager_state.state == HALT: ${reason}`);
    expect(within(chip("c1")).getByRole("status")).toHaveTextContent(reason);
    expect(within(chip("c1")).queryByText(/interval/)).toBeNull();
    expect(chip("c2")).not.toHaveAttribute("data-error");
    expect(within(chip("c2")).queryByRole("status")).toBeNull();
    // a code the catalog does not know
    expect(within(chip("c3")).getByRole("status")).toHaveTextContent(t("conditions.failed"));
    expect(screen.queryByText(/backend text/)).toBeNull();
  });

  it("shows an error of the whole request on every enabled chip", async () => {
    useWorkspaceStore.setState({ conditions: [halt("c1"), { ...halt("c2"), enabled: false }] });
    mockFetch({ [CONDITIONS]: () => apiErrorResponse(400, "invalid_request") });
    renderBar();
    await waitFor(() =>
      expect(within(chip("c1")).getByText(t("errors.invalid_request"))).toBeVisible(),
    );
    expect(within(chip("c2")).queryByText(t("errors.invalid_request"))).toBeNull();
  });

  it("removes a chip with its x", () => {
    useWorkspaceStore.setState({ conditions: [halt()] });
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    fireEvent.click(within(chip("c1")).getByRole("button", { name: t("ui.remove") }));
    expect(useWorkspaceStore.getState().conditions).toEqual([]);
  });

  it("adds a condition through the form", async () => {
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: t("conditions.add") }));
    const form = await screen.findByRole("dialog", { name: t("conditions.addTitle") });
    fireEvent.change(within(form).getByRole("searchbox"), { target: { value: "vesc1_current" } });
    fireEvent.click(within(form).getByRole("option", { name: /vesc1_current\.data/ }));
    fireEvent.change(within(form).getByRole("combobox", { name: t("conditions.form.operator") }), {
      target: { value: ">" },
    });
    fireEvent.change(within(form).getByRole("textbox", { name: t("conditions.form.value") }), {
      target: { value: "40" },
    });
    fireEvent.click(within(form).getByRole("button", { name: t("conditions.form.add") }));
    const conditions = useWorkspaceStore.getState().conditions;
    expect(conditions).toHaveLength(1);
    expect(conditions[0]?.expr).toMatchObject({ field: "vesc1_current.data", op: ">", value: 40 });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("vesc1_current.data > 40 A")).toBeVisible();
  });

  it("edits a condition from its chip", async () => {
    useWorkspaceStore.setState({ conditions: [halt()] });
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    fireEvent.click(within(chip("c1")).getByRole("button", { name: /autonomy_manager_state/ }));
    const form = await screen.findByRole("dialog", { name: t("conditions.editTitle") });
    fireEvent.change(within(form).getByRole("combobox", { name: t("conditions.form.value") }), {
      target: { value: "FINISH" },
    });
    fireEvent.click(within(form).getByRole("button", { name: t("conditions.form.save") }));
    expect(useWorkspaceStore.getState().conditions).toEqual([halt("c1", "FINISH")]);
  });

  it("shows a problem the schema shows also without a server error", async () => {
    // c1 is disabled (not sent), c2 is evaluated fine by the server
    useWorkspaceStore.setState({
      conditions: [{ ...halt("c1", "STOP"), enabled: false }, halt("c2")],
    });
    const { calls } = mockFetch({ [CONDITIONS]: answer({ c2: [iv(10, 20)] }) });
    renderBar();
    expect(within(chip("c1")).getByRole("status")).toHaveTextContent(
      t("errors.unknown_enum_label"),
    );
    await waitFor(() => expect(within(chip("c2")).getByText("1 interval, 0:10")).toBeVisible());
    expect(within(chip("c2")).queryByRole("status")).toBeNull();
    expect((calls[0]!.body as ConditionsRequest).conditions.map((c) => c.id)).toEqual(["c2"]);
  });

  it("does not flag an operator the server takes but the form does not offer", async () => {
    const c: Condition = {
      ...halt("c1"),
      expr: { type: "compare", field: "@time", op: ">", value: 30 },
    };
    useWorkspaceStore.setState({ conditions: [c] });
    mockFetch({ [CONDITIONS]: answer({ c1: [iv(30, 600)] }) });
    renderBar();
    await waitFor(() => expect(within(chip("c1")).getByText("1 interval, 9:30")).toBeVisible());
    expect(within(chip("c1")).queryByRole("status")).toBeNull();
  });

  it("keeps the list semantics of the chips", () => {
    useWorkspaceStore.setState({ conditions: [halt("c1"), halt("c2")] });
    mockFetch({ [CONDITIONS]: answer({}) });
    renderBar();
    const list = screen.getByRole("list", { name: t("conditions.title") });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
  });
});
