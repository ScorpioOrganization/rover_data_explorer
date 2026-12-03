import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { SplitButton } from "./SplitButton";

describe("SplitButton", () => {
  it("runs the main action on the main part", () => {
    const main = vi.fn();
    const other = vi.fn();
    render(
      <SplitButton
        label="Create"
        onClick={main}
        items={[{ id: "x", label: "Other", run: other }]}
        testId="split"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(main).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("opens the item list on the expand part and shows disabled hints", () => {
    const run = vi.fn();
    const blocked = vi.fn();
    render(
      <SplitButton
        label="Create"
        onClick={() => {}}
        items={[
          { id: "a", label: "Empty", run },
          { id: "b", label: "Guided", disabled: true, hint: "Later", run: blocked },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: i18n.t("ui.more") }));
    expect(screen.getByRole("menu")).toBeInTheDocument();
    const disabled = screen.getByRole("menuitem", { name: /Guided/ });
    expect(disabled).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Later")).toBeInTheDocument();
    fireEvent.click(disabled);
    expect(blocked).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: /Empty/ }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});
