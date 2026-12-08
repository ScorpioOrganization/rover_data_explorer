import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import i18n from "../i18n";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { testSchema } from "../test/fixtures/schema";
import { ConditionForm } from "./ConditionForm";

const initial = useSessionStore.getState();
beforeEach(() => {
  useSessionStore.setState(initial, true);
  useSessionStore.setState({
    key: testSchema.session_key,
    schema: testSchema,
    ctx: makeSchemaContext(testSchema),
  });
});

const t = (k: string) => i18n.t(k);

function pickField(search: string, field: string) {
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: search } });
  fireEvent.click(
    screen.getByRole("option", { name: new RegExp(field.replace(/[.[\]]/g, "\\$&")) }),
  );
}

function submit() {
  fireEvent.click(screen.getByRole("button", { name: t("conditions.form.add") }));
}

function submitted(onSubmit: ReturnType<typeof vi.fn>): Condition {
  expect(onSubmit).toHaveBeenCalledTimes(1);
  return onSubmit.mock.calls[0]![0] as Condition;
}

describe("ConditionForm", () => {
  it("stores the enum label, not the number", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("autonomy", "autonomy_manager_state.state");
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.value") }), {
      target: { value: "HALT" },
    });
    submit();
    const c = submitted(onSubmit);
    expect(c.expr).toEqual({
      type: "compare",
      field: "autonomy_manager_state.state",
      op: "==",
      value: "HALT",
    });
    expect(c.mode).toBe("highlight");
    expect(c.enabled).toBe(true);
    expect(c.min_duration_s).toBeNull();
    expect(c.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("allows several labels for in", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("autonomy", "autonomy_manager_state.state");
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.operator") }), {
      target: { value: "in" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "HALT" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "FINISH" }));
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: "in", value: ["HALT", "FINISH"] });
  });

  it("asks for at least one label for in", () => {
    const onSubmit = vi.fn();
    render(
      <ConditionForm
        initial={{
          expr: { type: "compare", field: "autonomy_manager_state.state", op: "in", value: [] },
        }}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(t("conditions.form.needLabel"));
  });

  it("rejects a non number value for a float field", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("vesc1_current", "vesc1_current.data");
    // the unit is shown next to the value
    expect(screen.getByTestId("condition-unit")).toHaveTextContent("A");
    fireEvent.change(screen.getByRole("textbox", { name: t("conditions.form.value") }), {
      target: { value: "abc" },
    });
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(t("conditions.form.notNumber"));
    fireEvent.change(screen.getByRole("textbox", { name: t("conditions.form.value") }), {
      target: { value: "40" },
    });
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.operator") }), {
      target: { value: ">" },
    });
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: ">", value: 40 });
  });

  it("sets min_duration_s from the input", () => {
    const onSubmit = vi.fn();
    render(
      <ConditionForm
        initial={{
          expr: { type: "compare", field: "vesc1_current.data", op: ">", value: 40 },
        }}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    const min = screen.getByRole("textbox", { name: t("conditions.form.minDuration") });
    fireEvent.change(min, { target: { value: "-1" } });
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(min, { target: { value: "5" } });
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.mode") }), {
      target: { value: "exclude" },
    });
    submit();
    const c = submitted(onSubmit);
    expect(c.min_duration_s).toBe(5);
    expect(c.mode).toBe("exclude");
  });

  it("marks changes for 1 s by default and takes Time in seconds", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("errors_counter", "errors_counter.data");
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.operator") }), {
      target: { value: "changed" },
    });
    expect(screen.getByRole("textbox", { name: t("conditions.form.mark") })).toHaveValue("1");
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: "changed", value: 1 });

    onSubmit.mockClear();
    pickField("time", "Time");
    expect(screen.getByRole("combobox", { name: t("conditions.form.operator") })).toHaveValue(">=");
    fireEvent.change(screen.getByRole("textbox", { name: t("conditions.form.value") }), {
      target: { value: "30" },
    });
    submit();
    expect(submitted(onSubmit).expr).toEqual({
      type: "compare",
      field: "@time",
      op: ">=",
      value: 30,
    });
  });

  it("keeps id and enabled of an edited condition and cancels", () => {
    const onSubmit = vi.fn();
    const onCancel = vi.fn();
    const c: Condition = {
      id: "c7",
      expr: { type: "compare", field: "vesc1_current.data", op: "<", value: 3 },
      min_duration_s: 2,
      mode: "only",
      enabled: false,
    };
    render(<ConditionForm initial={c} onSubmit={onSubmit} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: t("conditions.form.save") }));
    expect(submitted(onSubmit)).toEqual(c);
    fireEvent.click(screen.getByRole("button", { name: t("conditions.form.cancel") }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("needs a field", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(t("conditions.form.needField"));
  });
});
