// The Help menu of the header and the dialogs of its items "Keyboard shortcuts" and "About RDE"
// (registered by register.ts; M3 adds the tour and the help sheet to the same menu).
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { getHealth } from "../../data/api";
import { SHORTCUTS } from "../keyboard";
import { useMenuItems } from "../menus";
import { Dialog } from "../ui";
import { HeaderMenu } from "./HeaderMenu";
import "./shell.css";

type HelpDialog = "shortcuts" | "about";

const useHelpDialog = create<{ open: HelpDialog | null }>()(() => ({ open: null }));

/** Opens one of the help dialogs (the Help menu items call it). */
export function openHelpDialog(which: HelpDialog): void {
  useHelpDialog.setState({ open: which });
}

function isMac(): boolean {
  return typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
}

type T = (key: string) => string;

/** One key of a combo as the keyboard shows it: "Ctrl", "Space", "K". */
function keyText(key: string, t: T, mac: boolean): string {
  switch (key) {
    case "Mod":
      return mac ? t("app.key.modMac") : t("app.key.mod");
    case "Space":
      return t("app.key.space");
    case "ArrowLeft":
      return t("app.key.arrowLeft");
    case "ArrowRight":
      return t("app.key.arrowRight");
    case "ArrowUp":
      return t("app.key.arrowUp");
    case "ArrowDown":
      return t("app.key.arrowDown");
    case "Escape":
      return t("app.key.escape");
    default:
      return key;
  }
}

/** A combo of keyboard.ts ("Mod+K") as text: "Ctrl+K", or "Cmd+K" on a Mac. */
export function comboText(combo: string, t: T, mac = isMac()): string {
  return combo
    .split("+")
    .map((k) => keyText(k, t, mac))
    .join("+");
}

/** The shortcuts of keyboard.ts with their names (this dialog and the help sheet). */
export function ShortcutsTable() {
  const { t } = useTranslation();
  return (
    <table className="rde-shortcuts">
      <thead>
        <tr>
          <th scope="col">{t("app.help.shortcut")}</th>
          <th scope="col">{t("app.help.action")}</th>
        </tr>
      </thead>
      <tbody>
        {SHORTCUTS.map((s) => (
          <tr key={s.combo}>
            <td>
              <kbd>{comboText(s.combo, t)}</kbd>
            </td>
            <td>{t(s.label)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function ShortcutsDialog(p: { onClose(): void }) {
  const { t } = useTranslation();
  return (
    <Dialog open onClose={p.onClose} title={t("app.help.shortcuts")}>
      <ShortcutsTable />
    </Dialog>
  );
}

function AboutDialog(p: { onClose(): void }) {
  const { t } = useTranslation();
  const health = useQuery({ queryKey: ["health"], queryFn: getHealth });
  return (
    <Dialog open onClose={p.onClose} title={t("app.help.about")}>
      <p>{t("app.help.aboutText")}</p>
      {health.data && (
        <p className="rde-mono">{t("app.serverVersion", { version: health.data.version })}</p>
      )}
      {health.isError && <p data-tone="error">{t("app.serverUnreachable")}</p>}
    </Dialog>
  );
}

/** The Help menu button (items of menu `help`) and the open help dialog. */
export function HelpMenu() {
  const { t } = useTranslation();
  const items = useMenuItems("help");
  const open = useHelpDialog((s) => s.open);
  const close = () => useHelpDialog.setState({ open: null });
  return (
    <>
      <HeaderMenu label={t("app.help.menu")} items={items} />
      {open === "shortcuts" && <ShortcutsDialog onClose={close} />}
      {open === "about" && <AboutDialog onClose={close} />}
    </>
  );
}
