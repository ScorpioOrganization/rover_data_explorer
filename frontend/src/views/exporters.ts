// The exporters view types list: images through the view's handle, data through the export
// endpoint at full resolution.
import { useSessionStore } from "../app/stores/sessionStore";
import { useTimeStore } from "../app/stores/timeStore";
import { useWorkspaceStore } from "../app/stores/workspaceStore";
import { downloadBlob } from "../app/ui/download";
import { errorText } from "../app/ui/errorText";
import { showToast } from "../app/ui/Toast";
import { ApiError, exportView } from "../data/api";
import { effectiveWindow } from "../data/useViewData";
import i18n from "../i18n";
import { i18nKey } from "../i18n/keys";
import type { ViewSpec } from "../model/generated/ViewSpec";
import { getViewType } from "./registry";
import type { ExportContext, Exporter } from "./types";
import { NothingDrawnError, failedConditions, getViewHandle, viewWidth } from "./viewHandles";

/** File name of an image: title or kind, characters outside [A-Za-z0-9._-] as "_" (as the server). */
export function imageFileName(spec: ViewSpec, ext: "png" | "svg"): string {
  const base = (spec.title.trim() || spec.kind).replace(/[^A-Za-z0-9._-]+/g, "_");
  return `${base}.${ext}`;
}

function image<S extends ViewSpec>(id: "png" | "svg", label: string): Exporter<S> {
  return {
    id,
    label,
    async run(c: ExportContext<S>) {
      const handle = getViewHandle(c.spec.id);
      if (!handle) throw new Error(`view ${c.spec.id} has no image handle`);
      const blob = await (id === "png" ? handle.toPng() : handle.toSvg());
      downloadBlob(blob, imageFileName(c.spec, id));
    },
  };
}

function data<S extends ViewSpec>(
  id: "csv" | "json",
  label: string,
  asked: (spec: S) => ViewSpec | null,
): Exporter<S> {
  return {
    id,
    label,
    async run(c: ExportContext<S>) {
      const request = {
        view: asked(c.spec) ?? c.spec,
        window: c.window,
        pixel_width: c.pixelWidth,
        conditions: c.conditions,
      };
      const { blob, fileName } = await exportView(c.sessionKey, request, id);
      downloadBlob(blob, fileName);
    },
  };
}

/** PNG and SVG of the view, drawn by the handle its renderer registers (useRegisterViewHandle). */
export function imageExporters<S extends ViewSpec>(): Exporter<S>[] {
  return [image("png", i18nKey.t("views.export.png")), image("svg", i18nKey.t("views.export.svg"))];
}

/**
 * CSV and JSON of the view's data over its window, at full resolution (api.exportView). A view that
 * queries other encodings than its own gives them with `asked`.
 */
export function dataExporters<S extends ViewSpec>(
  asked: (spec: S) => ViewSpec | null = (spec) => spec,
): Exporter<S>[] {
  return [
    data("csv", i18nKey.t("views.export.csv"), asked),
    data("json", i18nKey.t("views.export.json"), asked),
  ];
}

/** The ExportContext of a view from the stores; null without the view, a session or a window. */
function exportContext(viewId: string): ExportContext<ViewSpec> | null {
  const spec = useWorkspaceStore.getState().views[viewId];
  const { key, ctx } = useSessionStore.getState();
  const global = useTimeStore.getState().window;
  if (!spec || !key || !ctx || !global) return null;
  const conditions = spec.ignore_workspace_conditions
    ? []
    : useWorkspaceStore.getState().conditions.filter((c) => c.enabled);
  return {
    spec,
    ctx,
    sessionKey: key,
    window: effectiveWindow(spec, global),
    conditions,
    pixelWidth: Math.round(viewWidth(viewId)),
  };
}

/**
 * True when an Only or Exclude condition of the view could not be evaluated: a file cannot carry
 * the marker of the header, so it must not look complete. A Highlight removes no rows.
 */
function leavesOutCondition(c: ExportContext<ViewSpec>): boolean {
  const failed = failedConditions(c.spec.id);
  return [...c.conditions, ...c.spec.filters].some(
    (cond) => cond.enabled && cond.mode !== "highlight" && failed.includes(cond.id),
  );
}

/**
 * Runs an exporter of the view's type with the view as it is now (its window and the enabled
 * workspace conditions). A failure shows an error toast (one that is not an ApiError is also
 * logged with console.error); the promise does not reject.
 */
export async function runExporter(
  viewId: string,
  exporterId: Exporter<ViewSpec>["id"],
): Promise<void> {
  try {
    const c = exportContext(viewId);
    const type = c ? getViewType(c.spec.kind) : undefined;
    const exporter = type?.exporters.find((e) => e.id === exporterId);
    if (!c || !exporter) throw new Error(`no ${exporterId} export for view ${viewId}`);
    if (type?.nothingShown?.(c.spec)) {
      showToast(i18n.t("views.export.nothingShown"), "warn");
      return;
    }
    if (leavesOutCondition(c)) {
      showToast(i18n.t("views.export.failedCondition"), "error");
      return;
    }
    await exporter.run(c);
  } catch (e) {
    if (e instanceof ApiError) {
      showToast(errorText(e), "error");
    } else if (e instanceof NothingDrawnError) {
      showToast(i18n.t("views.export.nothingDrawn"), "warn");
    } else {
      // not the server's answer but a fault here (no handle, a renderer bug): keep the stack
      console.error(e);
      showToast(i18n.t("views.export.failed"), "error");
    }
  }
}
