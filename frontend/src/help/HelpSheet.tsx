import { useEffect, useId, useRef } from "react";
import { useTranslation } from "react-i18next";
import { startTourWithSession } from "../app/sample";
import { ShortcutsTable } from "../app/shell/HelpMenu";
import { Button, Drawer } from "../app/ui";
import { HELP_SECTIONS, sectionKeys, type HelpSectionId } from "./sections";
import { useHelpStore } from "./store";
import "./help.css";

/** The help side sheet with its seven sections; the page stays usable next to it. */
export function HelpSheet() {
  const { t } = useTranslation();
  const open = useHelpStore((s) => s.sheetOpen);
  const touring = useHelpStore((s) => s.tourStep !== null);
  const { closeSheet } = useHelpStore.getState();
  return (
    <Drawer
      open={open}
      onClose={closeSheet}
      title={t("help.sheet.title")}
      className={touring ? "rde-help-sheet rde-help-sheet-touring" : "rde-help-sheet"}
    >
      <Button onClick={() => void startTourWithSession()}>{t("help.sheet.startTour")}</Button>
      {HELP_SECTIONS.map((id) => (
        <Section key={id} id={id} />
      ))}
    </Drawer>
  );
}

function Section({ id }: { id: HelpSectionId }) {
  const { t } = useTranslation();
  const titleId = useId();
  const root = useRef<HTMLElement>(null);
  // the number of the request for this section, 0 when another one (or none) was asked for
  const asked = useHelpStore((s) => (s.section === id ? s.sheetRequest : 0));
  const { title, body } = sectionKeys(id);
  useEffect(() => {
    const el: Partial<HTMLElement> | null = root.current;
    if (asked > 0) el?.scrollIntoView?.({ block: "start" }); // jsdom has none
  }, [asked]);
  return (
    <section ref={root} aria-labelledby={titleId} className="rde-help-section">
      <h3 id={titleId}>{t(title)}</h3>
      <p>{t(body)}</p>
      {id === "shortcuts" && <ShortcutsTable />}
    </section>
  );
}
