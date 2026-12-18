import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useTimeStore } from "../../app/stores/timeStore";
import { errorText } from "../../app/ui/errorText";
import { ApiError } from "../../data/api";
import { createQueryClient } from "../../data/queryClient";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { makeSchemaContext } from "../../model/schemaContext";
import { addFieldToSpec, emptyViewSpec } from "../../model/viewSpec";
import { S0, at, testSchema } from "../../test/fixtures/schema";
import { ViewEmptyState } from "./ViewEmptyState";
import type { EmptyReason } from "./emptyReason";

const initial = { session: useSessionStore.getState(), time: useTimeStore.getState() };

beforeEach(() => {
  useSessionStore.setState(initial.session, true);
  useTimeStore.setState(initial.time, true);
  useSessionStore.setState({
    key: testSchema.session_key,
    schema: testSchema,
    ctx: makeSchemaContext(testSchema),
  });
  useTimeStore.getState().init({ t0_ns: S0, t1_ns: at(600) }, { t0_ns: at(100), t1_ns: at(200) });
});

const spec = addFieldToSpec(
  addFieldToSpec(emptyViewSpec(), "vesc1_current.data"),
  "vesc1_temperature.data",
);

function show(reason: EmptyReason, s: ViewSpec = spec) {
  const client = createQueryClient();
  const onChange = vi.fn<(next: ViewSpec) => void>();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  render(<ViewEmptyState reason={reason} spec={s} onChange={onChange} />, { wrapper });
  return { onChange, client };
}

describe("ViewEmptyState", () => {
  it("no fields shows the drag hint without a fix", () => {
    show({ kind: "no_fields" }, emptyViewSpec());
    expect(screen.getByText("Drag fields from the data tree onto X, Y, Color")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("no data offers the whole session", () => {
    show({ kind: "no_data" });
    fireEvent.click(screen.getByRole("button", { name: "Show the whole session" }));
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) });
  });

  it("Show whole session unpins a pinned view", () => {
    const pinned: ViewSpec = {
      ...spec,
      time: { scope: "pinned", t0_ns: at(10), t1_ns: at(20) },
    };
    const { onChange } = show({ kind: "no_data" }, pinned);
    fireEvent.click(screen.getByRole("button", { name: "Show the whole session" }));
    expect(onChange).toHaveBeenCalledWith({ ...pinned, time: { scope: "global" } });
    expect(useTimeStore.getState().window).toEqual({ t0_ns: S0, t1_ns: at(600) });
  });

  it("all excluded offers to ignore the workspace conditions", () => {
    const { onChange } = show({ kind: "all_excluded" });
    fireEvent.click(screen.getByRole("button", { name: /ignore the workspace conditions/i }));
    expect(onChange).toHaveBeenCalledWith({ ...spec, ignore_workspace_conditions: true });
  });

  it("topic missing names the topics and removes their fields", () => {
    const s = addFieldToSpec(spec, "gone_topic.data");
    const { onChange } = show({ kind: "topic_missing", entries: ["gone_topic"] }, s);
    expect(screen.getByText(/gone_topic/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /remove/i }));
    expect(onChange.mock.calls[0]?.[0].encodings.y.map((e) => e.field)).toEqual([
      "vesc1_current.data",
      "vesc1_temperature.data",
    ]);
  });

  it("topic empty names the topic without a fix", () => {
    show({ kind: "topic_empty", entries: ["path_planner_cancel_path"] });
    expect(screen.getByText(/path_planner_cancel_path/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tolerance fix text depends on a custom tolerance", () => {
    const custom: ViewSpec = {
      ...spec,
      align: { base: "vesc1_current", method: "previous", tolerance_s: 0.1 },
    };
    const reason: EmptyReason = {
      kind: "tolerance_too_small",
      series: ["vesc1_temperature.data"],
      partial: false,
    };
    const first = show(reason, custom);
    expect(screen.getByText(/vesc1_temperature\.data/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use the default tolerance" }));
    expect(first.onChange.mock.calls[0]?.[0].align?.tolerance_s).toBeNull();
    const second = show(reason, {
      ...custom,
      align: { base: "vesc1_current", method: "previous", tolerance_s: null },
    });
    fireEvent.click(screen.getByRole("button", { name: "Match the nearest sample" }));
    expect(second.onChange.mock.calls[0]?.[0].align?.method).toBe("nearest");
  });

  it("error shows the translated code and retries the view query", () => {
    const error = new ApiError(500, "internal", "secret backend text");
    const { client } = show({ kind: "error", error });
    expect(screen.getByText(errorText(error))).toBeInTheDocument();
    expect(screen.queryByText(/secret backend text/)).toBeNull();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
