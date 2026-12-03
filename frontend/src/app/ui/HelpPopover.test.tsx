import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import i18n from "../../i18n";
import { helpKeys } from "../../help/topics";
import { HelpPopover } from "./HelpPopover";

describe("HelpPopover", () => {
  it("shows the topic title and body from the catalog", () => {
    render(<HelpPopover topic="time.field" />);
    const { title, body } = helpKeys("time.field");
    expect(screen.queryByText(i18n.t(title))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: i18n.t("ui.help.open") }));
    expect(screen.getByRole("dialog", { name: i18n.t(title) })).toBeInTheDocument();
    expect(screen.getByText(i18n.t(body))).toBeInTheDocument();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText(i18n.t(title))).toBeNull();
  });
});
