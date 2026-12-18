import { useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { addFieldChecked } from "../../builder/shelfLogic";
import { hasFieldDrag, readFieldDrag } from "../../datatree/drag";
import type { ResultMeta } from "../../data/resultMeta";
import { ViewSizeContext, useViewData } from "../../data/useViewData";
import { parseFieldRef } from "../../model/fieldRef";
import type { ViewSpec } from "../../model/generated/ViewSpec";
import { NO_ENCODINGS } from "../../model/viewSpec";
import { getViewType } from "../../views/registry";
import {
  DEFAULT_VIEW_WIDTH,
  reportFailedConditions,
  reportViewWidth,
} from "../../views/viewHandles";
import { useSessionStore } from "../stores/sessionStore";
import { useWorkspaceStore } from "../stores/workspaceStore";
import { useEscapeLayer } from "../ui/escapeStack";
import { HelpPopover } from "../ui/HelpPopover";
import { Icon } from "../ui/icons";
import { TextInput } from "../ui/TextInput";
import { showToast } from "../ui/Toast";
import { ViewMenu } from "./ViewMenu";
import "./workspace.css";

/** Height of the view body before it is measured. */
const DEFAULT_VIEW_HEIGHT = 400;

/** The title a view shows: its own, else its Y fields joined by ", ", else its type's label. */
export function useViewTitle(spec: ViewSpec | undefined): string {
  const { t } = useTranslation();
  if (!spec) return "";
  if (spec.title.trim() !== "") return spec.title;
  const y = spec.encodings.y.map((e) => e.field);
  if (y.length > 0) return y.join(", ");
  const type = getViewType(spec.kind);
  return type ? t(type.label) : spec.kind;
}

/** A view in the docking area: header (title, pin, help, menu) and the body with the renderer. */
export function ViewFrame(p: { viewId: string }) {
  const spec = useWorkspaceStore((s) => s.views[p.viewId]);
  return spec ? <Frame spec={spec} /> : null;
}

/** A valid field of a drag, else null. */
function droppedField(e: DragEvent): string | null {
  const field = readFieldDrag(e);
  if (field === null) return null;
  try {
    parseFieldRef(field);
    return field;
  } catch {
    return null;
  }
}

function Frame({ spec }: { spec: ViewSpec }) {
  const { t } = useTranslation();
  const id = spec.id;
  const type = getViewType(spec.kind);
  const ctx = useSessionStore((s) => s.ctx);
  const body = useRef<HTMLDivElement>(null);
  // null until the body is measured (a panel behind another tab has no size)
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [meta, setMeta] = useState<ResultMeta | null>(null);
  const failed = meta?.failedConditions.length ?? 0;
  useEffect(() => reportFailedConditions(id, meta?.failedConditions ?? []), [id, meta]);
  // what the renderer queries, so both share one request
  const asked = useMemo(
    () => (type?.asked ? type.asked(spec) : spec) ?? { ...spec, encodings: NO_ENCODINGS },
    [type, spec],
  );
  const store = useWorkspaceStore.getState;

  // The body size, for the renderer and for exports; a hidden (0 size) body keeps the last size.
  useLayoutEffect(() => {
    const el = body.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (width <= 0 || height <= 0) return;
      setSize((s) => (s?.width === width && s.height === height ? s : { width, height }));
      reportViewWidth(id, width);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [id]);

  const onChange = (next: ViewSpec) => store().updateView(id, () => next);

  return (
    <div
      className="rde-view-frame"
      data-testid="frame"
      onClick={(e) => {
        // A click of a menu item bubbles here (React events follow the component tree): the
        // item chose the selection itself (Duplicate selects the copy, Close removes the view).
        if (e.target instanceof Element && e.target.closest("[role=menu]")) return;
        if (id in store().views) store().selectView(id);
      }}
    >
      <div className="rde-view-header">
        <Title spec={spec} />
        {spec.time.scope === "pinned" && (
          <span className="rde-view-pinned">
            <Icon name="pin" size={14} label={t("views.pinned")} />
          </span>
        )}
        {failed > 0 && (
          <span
            className="rde-view-conditions-failed"
            data-conditions-failed={failed}
            title={t("workspace.view.conditionsFailedHint")}
          >
            <Icon name="warning" size={14} />
            <span>{t("workspace.view.conditionsFailed", { count: failed })}</span>
          </span>
        )}
        {type && <HelpPopover topic={type.help} />}
        <ViewMenu spec={spec} type={type} ctx={ctx} />
      </div>
      <div
        ref={body}
        className="rde-view-body"
        data-testid={`view-${id}`}
        data-kind={spec.kind}
        data-rows-in-window={meta ? meta.rowsInWindow : undefined}
        data-rows-after-conditions={meta ? meta.rowsAfterConditions : undefined}
        onDragOver={(e) => {
          if (!hasFieldDrag(e)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(e) => {
          const field = droppedField(e);
          if (field === null) return;
          e.preventDefault();
          const current = store().views[id];
          if (!current || !ctx) return;
          // the rule of the inspector shelves: a list of numbers adds its element [0], a field
          // the shelf does not take is refused with its reason
          const result = addFieldChecked(current, field, ctx);
          if ("refused" in result) {
            showToast(result.refused, "warn");
            return;
          }
          store().updateView(id, () => result.spec);
          store().selectView(id);
        }}
      >
        <ViewSizeContext.Provider value={size}>
          {!type && (
            <div className="rde-empty-state">{t("views.unknownKind", { kind: spec.kind })}</div>
          )}
          {type && ctx && (
            <>
              <RowCounts spec={asked} onMeta={setMeta} />
              <type.Renderer
                spec={spec}
                ctx={ctx}
                width={size?.width ?? DEFAULT_VIEW_WIDTH}
                height={size?.height ?? DEFAULT_VIEW_HEIGHT}
                onChange={onChange}
              />
            </>
          )}
        </ViewSizeContext.Provider>
      </div>
    </div>
  );
}

// Reads the row counts and the failed conditions of the view's result. `spec` is the one the
// renderer queries (ViewType.asked), so react-query sends one request for both.
function RowCounts(p: { spec: ViewSpec; onMeta(m: ResultMeta | null): void }) {
  const { meta } = useViewData(p.spec);
  const { onMeta } = p;
  useLayoutEffect(() => onMeta(meta), [meta, onMeta]);
  return null;
}

/** The title; double click edits it, Enter or leaving the field keeps it, Escape cancels. */
function Title({ spec }: { spec: ViewSpec }) {
  const { t } = useTranslation();
  const title = useViewTitle(spec);
  const [draft, setDraft] = useState<string | null>(null);
  // Set by Escape: a blur while the field goes away must not keep the draft.
  const cancelled = useRef(false);
  const editing = draft !== null;
  useEscapeLayer(editing, () => {
    cancelled.current = true;
    setDraft(null);
  });

  const commit = () => {
    if (draft === null || cancelled.current) return;
    const next = draft.trim();
    useWorkspaceStore.getState().updateView(spec.id, (s) => ({ ...s, title: next }));
    setDraft(null);
  };

  if (editing) {
    return (
      <TextInput
        className="rde-view-title-input"
        label={t("views.rename")}
        value={draft}
        placeholder={title}
        autoFocus
        onChange={setDraft}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit();
        }}
      />
    );
  }
  return (
    <span
      className="rde-view-title"
      data-testid="frame-title"
      title={title}
      onDoubleClick={() => {
        cancelled.current = false;
        setDraft(spec.title);
      }}
    >
      {title}
    </span>
  );
}
