import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import i18n from "../i18n";
import type { Condition } from "../model/generated/Condition";
import { makeSchemaContext } from "../model/schemaContext";
import { fieldInfo, testSchema } from "../test/fixtures/schema";
import { ConditionForm } from "./ConditionForm";

// the test schema plus a bool field
const schema = {
  ...testSchema,
  topics: [
    ...testSchema.topics,
    { ...testSchema.topics[0]!, entry: "estop", fields: [fieldInfo("estop.engaged", "bool")] },
  ],
};

const initial = useSessionStore.getState();
beforeEach(() => {
  useSessionStore.setState(initial, true);
  useSessionStore.setState({
    key: schema.session_key,
    schema,
    ctx: makeSchemaContext(schema),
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

  it("takes true or false for a bool field", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("estop", "estop.engaged");
    const ops = screen.getByRole("combobox", { name: t("conditions.form.operator") });
    expect([...ops.querySelectorAll("option")].map((o) => o.value)).toEqual([
      "==",
      "!=",
      "changed",
    ]);
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.value") }), {
      target: { value: "false" },
    });
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({
      field: "estop.engaged",
      op: "==",
      value: false,
    });
  });

  it("takes text and several lines of text for in", () => {
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("device_name", "rover_can_driver_devices_status.data[].device_name");
    fireEvent.change(screen.getByRole("textbox", { name: t("conditions.form.value") }), {
      target: { value: "vesc1" },
    });
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: "==", value: "vesc1" });

    onSubmit.mockClear();
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.operator") }), {
      target: { value: "in" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: t("conditions.form.textValues") }), {
      target: { value: "vesc1\nvesc2" },
    });
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: "in", value: ["vesc1", "vesc2"] });
  });

  it("rejects a changed mark that is not above 0 and ties the error to the input", () => {
    const onSubmit = vi.fn();
    render(
      <ConditionForm
        initial={{
          expr: { type: "compare", field: "errors_counter.data", op: "changed", value: null },
        }}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    const mark = screen.getByRole("textbox", { name: t("conditions.form.mark") });
    for (const value of ["0", "-2", "x", "1e-12"]) {
      fireEvent.change(mark, { target: { value } });
      submit();
      expect(onSubmit).not.toHaveBeenCalled();
      const alert = screen.getByRole("alert");
      expect(alert).toHaveTextContent(t("conditions.form.notPositive"));
      expect(mark).toHaveAttribute("aria-invalid", "true");
      expect(mark.getAttribute("aria-describedby")).toContain(alert.id);
    }
    fireEvent.change(mark, { target: { value: "0.5" } });
    submit();
    expect(submitted(onSubmit).expr).toMatchObject({ op: "changed", value: 0.5 });
  });

  it("flags an unknown enum label of an imported condition before saving", () => {
    const onSubmit = vi.fn();
    const c: Condition = {
      id: "c1",
      expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "STOP" },
      min_duration_s: null,
      mode: "highlight",
      enabled: true,
    };
    render(<ConditionForm initial={c} onSubmit={onSubmit} onCancel={() => {}} />);
    expect(screen.getByRole("alert")).toHaveTextContent(t("errors.unknown_enum_label"));
    fireEvent.click(screen.getByRole("button", { name: t("conditions.form.save") }));
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.value") }), {
      target: { value: "HALT" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("conditions.form.save") }));
    expect(submitted(onSubmit).expr).toMatchObject({ value: "HALT" });
  });

  it("names the field of an imported condition that this session does not have", () => {
    const onSubmit = vi.fn();
    render(
      <ConditionForm
        initial={{
          id: "c1",
          expr: { type: "compare", field: "vesc9_current.data", op: ">", value: 3 },
        }}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    expect(screen.getByText("vesc9_current.data")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent(t("errors.unknown_entry"));
    expect(screen.queryByText(t("conditions.form.needField"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("conditions.form.save") }));
    expect(onSubmit).not.toHaveBeenCalled();
    // picking a field of this session clears it
    pickField("vesc1_current", "vesc1_current.data");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("ConditionForm on a page that is not a secure context", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("adds a condition without crypto.randomUUID (http to a host other than localhost)", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: real.getRandomValues.bind(real) });
    const onSubmit = vi.fn();
    render(<ConditionForm onSubmit={onSubmit} onCancel={() => {}} />);
    pickField("autonomy", "autonomy_manager_state.state");
    fireEvent.change(screen.getByRole("combobox", { name: t("conditions.form.value") }), {
      target: { value: "HALT" },
    });
    submit();
    expect(submitted(onSubmit).id).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("ConditionForm hints and errors (M3.31)", () => {
  it("a swapped operator shows a hint", () => {
    render(<ConditionForm onSubmit={vi.fn()} onCancel={() => {}} />);
    pickField("vesc1_current", "vesc1_current.data");
    const op = () => screen.getByRole("combobox", { name: t("conditions.form.operator") });
    fireEvent.change(op(), { target: { value: ">" } });
    expect(screen.queryByText(/does not fit/)).toBeNull();
    pickField("estop", "estop.engaged");
    const hint = i18n.t("conditions.form.operatorSwapped", {
      from: t("conditions.op.gt"),
      to: t("conditions.op.eq"),
    });
    expect(screen.getByRole("status")).toHaveTextContent(hint);
    expect(op()).toHaveAccessibleDescription(hint);
    // the hint goes once the operator is chosen again
    fireEvent.change(op(), { target: { value: "!=" } });
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
  });

  it("the form error clears on the next edit", () => {
    render(<ConditionForm onSubmit={vi.fn()} onCancel={() => {}} />);
    pickField("vesc1_current", "vesc1_current.data");
    const value = screen.getByRole("textbox", { name: t("conditions.form.value") });
    fireEvent.change(value, { target: { value: "abc" } });
    submit();
    expect(screen.getByRole("alert")).toHaveTextContent(t("conditions.form.notNumber"));
    expect(value).toHaveAccessibleDescription(t("conditions.form.notNumber"));
    fireEvent.change(value, { target: { value: "ab" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ties a field error to the field search", () => {
    render(<ConditionForm onSubmit={vi.fn()} onCancel={() => {}} />);
    submit();
    expect(screen.getByRole("searchbox")).toHaveAccessibleDescription(
      t("conditions.form.needField"),
    );
  });

  it("ties a value error to its Select", () => {
    render(
      <ConditionForm
        initial={{
          expr: { type: "compare", field: "autonomy_manager_state.state", op: "==", value: "NOPE" },
        }}
        onSubmit={vi.fn()}
        onCancel={() => {}}
      />,
    );
    const value = screen.getByRole("combobox", { name: t("conditions.form.value") });
    expect(value).toHaveAttribute("aria-invalid", "true");
    expect(value).toHaveAccessibleDescription(t("errors.unknown_enum_label"));
  });
});
