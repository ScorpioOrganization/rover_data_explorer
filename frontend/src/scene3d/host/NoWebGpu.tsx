import { useTranslation } from "react-i18next";
import { useSessionStore } from "../../app/stores/sessionStore";
import { useWorkspaceStore } from "../../app/stores/workspaceStore";
import { Button } from "../../app/ui/Button";
import { Icon } from "../../app/ui/icons";
import { i18nKey } from "../../i18n/keys";
import { getViewType } from "../../views/registry";
import { NothingDrawnError, useRegisterViewHandle } from "../../views/viewHandles";
import type { WebGpuStatus } from "../webgpu";
import "../../views/common/emptyState.css";

type Reason = Extract<WebGpuStatus, { ok: false }>["reason"];

const REASON: Record<Reason, string> = {
  "insecure-context": i18nKey.t("scene3d.noWebGpu.insecureContext"),
  "no-navigator-gpu": i18nKey.t("scene3d.noWebGpu.noNavigatorGpu"),
  "no-adapter": i18nKey.t("scene3d.noWebGpu.noAdapter"),
  "no-offscreen-canvas": i18nKey.t("scene3d.noWebGpu.noOffscreenCanvas"),
};

const nothing = () => Promise.reject(new NothingDrawnError());
const NO_PICTURE = { toPng: nothing, toSvg: nothing };

/** Turns the view into a Map 2D, which needs no WebGPU; id, title, time and filters stay. */
function openMap2d(viewId: string): void {
  const ctx = useSessionStore.getState().ctx;
  const type = getViewType("map2d");
  if (!ctx || !type) return;
  useWorkspaceStore.getState().updateView(viewId, (spec) => ({
    ...type.defaults(ctx),
    id: spec.id,
    title: spec.title,
    time: spec.time,
    filters: spec.filters,
    ignore_workspace_conditions: spec.ignore_workspace_conditions,
  }));
}

/** Why there is no 3D picture here, with the way to a view that works. */
export function NoWebGpu(p: { viewId: string; reason: Reason }) {
  const { t } = useTranslation();
  // Export says "no chart is shown" and not "the export did not work"
  useRegisterViewHandle(p.viewId, NO_PICTURE);
  return (
    <div className="rde-empty-state" role="status" data-reason={p.reason}>
      <Icon name="warning" />
      <strong>{t("scene3d.noWebGpu.title")}</strong>
      <span className="rde-empty-text">{t(REASON[p.reason])}</span>
      <Button onClick={() => openMap2d(p.viewId)}>{t("scene3d.noWebGpu.openMap2d")}</Button>
    </div>
  );
}
