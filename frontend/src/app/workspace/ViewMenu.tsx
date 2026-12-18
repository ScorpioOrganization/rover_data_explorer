import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { i18nKey } from "../../i18n/keys";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import type { SchemaContext } from "../../model/schemaContext";
import { runExporter } from "../../views/exporters";
import type { ViewType } from "../../views/types";
import { useTimeStore } from "../stores/timeStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { IconButton } from "../ui/IconButton";
import { Menu, type MenuItem } from "../ui/Menu";

/**
 * The menu of a view frame: Duplicate (selects the copy), Export (a second menu with the
 * exporters of the type), Pin time window or Unpin, Reset (to the type's defaults), Close.
 */
export function ViewMenu(p: {
  spec: ViewSpec;
  type: ViewType | undefined;
  ctx: SchemaContext | null;
}) {
  const { t } = useTranslation();
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<"main" | "export" | null>(null);
  const timeWindow = useTimeStore((s) => s.window);
  const { spec, type, ctx } = p;
  const id = spec.id;
  const store = useWorkspaceStore.getState;
  const pinned = spec.time.scope === "pinned";
  const exporters = type?.exporters ?? [];
  const nothingShown = type?.nothingShown?.(spec) === true;

  const main: MenuItem[] = [
    {
      id: "duplicate",
      label: i18nKey.t("views.menu.duplicate"),
      run: () => store().selectView(store().duplicateView(id)),
    },
    {
      id: "export",
      label: i18nKey.t("views.menu.export"),
      icon: "export",
      disabled: exporters.length === 0,
      run: () => setOpen("export"),
    },
    pinned
      ? {
          id: "unpin",
          label: i18nKey.t("views.menu.unpin"),
          icon: "unpin",
          run: () => store().updateView(id, (s) => ({ ...s, time: { scope: "global" } })),
        }
      : {
          id: "pin",
          label: i18nKey.t("views.menu.pin"),
          icon: "pin",
          disabled: timeWindow === null,
          run: () => {
            if (!timeWindow) return;
            store().updateView(id, (s) => ({ ...s, time: { scope: "pinned", ...timeWindow } }));
          },
        },
    {
      id: "reset",
      label: i18nKey.t("views.menu.reset"),
      disabled: !type || !ctx,
      run: () => {
        if (type && ctx) store().resetView(id, type.defaults(ctx));
      },
    },
    {
      id: "close",
      label: i18nKey.t("views.menu.close"),
      icon: "close",
      run: () => store().removeView(id),
    },
  ];

  const exportItems: MenuItem[] = exporters.map((e) => ({
    id: e.id,
    label: e.label,
    ...(nothingShown ? { disabled: true, hint: i18nKey.t("views.export.nothingShown") } : {}),
    run: () => void runExporter(id, e.id),
  }));

  return (
    <>
      <IconButton
        ref={anchor}
        icon="menu"
        size={14}
        label={t("views.menu.open")}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        onClick={() => setOpen((o) => (o === null ? "main" : null))}
      />
      <Menu
        items={main}
        open={open === "main"}
        onClose={() => setOpen((o) => (o === "main" ? null : o))}
        anchorRef={anchor}
        label={t("views.menu.open")}
        align="end"
      />
      <Menu
        items={exportItems}
        open={open === "export"}
        onClose={() => setOpen((o) => (o === "export" ? null : o))}
        anchorRef={anchor}
        label={t("views.menu.export")}
        align="end"
      />
    </>
  );
}
