import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "../app/stores/sessionStore";
import i18n from "../i18n";
import { makeSchemaContext } from "../model/schemaContext";
import { testSchema } from "../test/fixtures/schema";
import { FieldPicker } from "./FieldPicker";

const initial = useSessionStore.getState();
beforeEach(() => {
  useSessionStore.setState(initial, true);
  useSessionStore.setState({
    key: testSchema.session_key,
    schema: testSchema,
    ctx: makeSchemaContext(testSchema),
  });
});

describe("FieldPicker", () => {
  it("searches and returns the FieldRef", () => {
    const onChange = vi.fn();
    render(<FieldPicker value={null} onChange={onChange} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "position.y" } });
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    fireEvent.click(options[0]!);
    expect(onChange).toHaveBeenCalledWith("robot_pose.pose.position.y");
  });

  it("returns the first match on Enter", () => {
    const onChange = vi.fn();
    render(<FieldPicker value={null} onChange={onChange} />);
    const box = screen.getByRole("searchbox");
    fireEvent.change(box, { target: { value: "vesc1_temp" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("vesc1_temperature.data");
  });

  it("marks the current value", () => {
    render(<FieldPicker value="vesc1_current.data" onChange={() => {}} />);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("vesc1_current.data");
  });

  it("lists Time only with allowTime", () => {
    const { rerender } = render(<FieldPicker value={null} onChange={() => {}} />);
    expect(screen.queryByRole("option", { name: i18n.t("datatree.time") })).toBeNull();
    rerender(<FieldPicker value={null} onChange={() => {}} allowTime />);
    expect(screen.getByRole("option", { name: i18n.t("datatree.time") })).toBeInTheDocument();
  });

  it("applies the filter to fields and to Time", () => {
    const onlyEnums = (info: { ty: string } | null) => info !== null && info.ty === "enum";
    render(<FieldPicker value={null} onChange={() => {}} allowTime filter={onlyEnums} />);
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("autonomy_manager_state.state");
  });

  it("says when nothing matches", () => {
    render(<FieldPicker value={null} onChange={() => {}} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByText(i18n.t("datatree.picker.none"))).toBeInTheDocument();
  });
});

describe("FieldPicker keyboard (M3.31)", () => {
  it("the picker exposes the active option with aria-activedescendant", () => {
    const onChange = vi.fn();
    render(<FieldPicker value={null} onChange={onChange} />);
    const box = screen.getByRole("searchbox");
    const options = screen.getAllByRole("option");
    expect(box).toHaveAttribute("aria-activedescendant", options[0]!.id);
    expect(options.every((o) => o.getAttribute("tabindex") !== "0")).toBe(true);
    fireEvent.keyDown(box, { key: "ArrowDown" });
    expect(box).toHaveAttribute("aria-activedescendant", options[1]!.id);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(box).toHaveAttribute("aria-activedescendant", options[0]!.id);
    fireEvent.keyDown(box, { key: "End" });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(options[options.length - 1]!.dataset.field);
  });

  it("takes an aria-describedby for its search", () => {
    render(<FieldPicker value={null} onChange={vi.fn()} describedBy="err" />);
    expect(screen.getByRole("searchbox")).toHaveAttribute("aria-describedby", "err");
  });
});
