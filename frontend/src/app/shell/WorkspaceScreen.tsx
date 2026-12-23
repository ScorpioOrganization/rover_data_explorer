// The workspace of one session (docs/ui/README.md "Workspace"): opens the session, sets the time
// range, then shows the regions (condition bar, data tree, docking area, inspector, timeline) and
// runs the session effects (workspace persistence and the like) once.
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BuilderDialogs } from "../../builder/BuilderDialogs";
import { subscribeIngest } from "../../data/events";
import { useWorkspaceLoaded } from "../persistence/loadState";
import { Region, SessionEffects } from "../regions";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { Button, errorText } from "../ui";
import { Still } from "../ui/Still";
import type { Route } from "./route";
import { SideColumn } from "./SideColumn";
import "./shell.css";
import { sessionWindow } from "../../model/time";

type Phase = { key: string; type: "ready" } | { key: string; type: "failed"; error: unknown };

/**
 * Opens `sessionKey` (schema, then `useTimeStore.init(sessionWindow(start_ns, end_ns))`) and shows its
 * workspace. The session effects mount only after the time range is set, so the workspace they
 * load (window, playhead) is not replaced by the init afterwards.
 */
export function WorkspaceScreen(p: { sessionKey: string; onNavigate(r: Route): void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const key = p.sessionKey;
  const [phase, setPhase] = useState<Phase | null>(null);

  useEffect(() => {
    let cancelled = false;
    useSessionStore
      .getState()
      .open(key)
      .then(
        () => {
          const { key: openKey, schema } = useSessionStore.getState();
          if (cancelled || openKey !== key || !schema) return;
          useTimeStore.getState().init(sessionWindow(schema.start_ns, schema.end_ns));
          setPhase({ key, type: "ready" });
        },
        (e: unknown) => {
          if (!cancelled) setPhase({ key, type: "failed", error: e });
        },
      );
    return () => {
      cancelled = true;
    };
  }, [key]);

  // Results are cached for good (staleTime Infinity) and a re-ingest of unchanged files keeps the
  // key: when this session's ingest finishes, its views, conditions and voxel info load again.
  useEffect(
    () =>
      subscribeIngest(key, (e) => {
        if (e.type !== "finished") return;
        void client.invalidateQueries({ queryKey: ["view", key] });
        void client.invalidateQueries({ queryKey: ["conditions", key] });
        void client.invalidateQueries({ queryKey: ["voxel-info", key] });
      }),
    [client, key],
  );

  const current = phase?.key === key ? phase : null;
  if (current === null) {
    return <p className="rde-workspace-message">{t("app.workspace.opening")}</p>;
  }
  if (current.type === "failed") {
    return (
      <div className="rde-workspace-message" data-tone="error">
        <p>{t("app.workspace.failed")}</p>
        <p>{errorText(current.error)}</p>
        <Button onClick={() => p.onNavigate({ screen: "sessions" })}>{t("app.sessions")}</Button>
      </div>
    );
  }
  return <WorkspaceLayout sessionKey={key} />;
}

/** Data tree and inspector width in px at the start. */
const TREE_WIDTH = 280;
const INSPECTOR_WIDTH = 320;

function WorkspaceLayout({ sessionKey }: { sessionKey: string }) {
  const { t } = useTranslation();
  // an edit before the saved workspace has loaded would be replaced by it
  const loaded = useWorkspaceLoaded(sessionKey);
  const [tree, setTree] = useState({ open: true, width: TREE_WIDTH });
  const [inspector, setInspector] = useState({ open: true, width: INSPECTOR_WIDTH });
  return (
    <div className="rde-workspace">
      <SessionEffects />
      <BuilderDialogs sessionKey={sessionKey} />
      <div className="rde-workspace-conditionbar">
        <Still when={!loaded}>
          <Region id="conditionbar" />
        </Still>
      </div>
      <div className="rde-workspace-columns">
        <SideColumn
          side="start"
          open={tree.open}
          width={tree.width}
          onToggle={() => setTree((c) => ({ ...c, open: !c.open }))}
          onResize={(width) => setTree((c) => ({ ...c, width }))}
          labels={{
            hide: t("app.column.hideTree"),
            show: t("app.column.showTree"),
            resize: t("app.column.resizeTree"),
          }}
        >
          <Still when={!loaded}>
            <Region id="datatree" />
          </Still>
        </SideColumn>
        <div className="rde-workspace-docking">
          <Region id="docking" />
        </div>
        <SideColumn
          side="end"
          open={inspector.open}
          width={inspector.width}
          onToggle={() => setInspector((c) => ({ ...c, open: !c.open }))}
          onResize={(width) => setInspector((c) => ({ ...c, width }))}
          labels={{
            hide: t("app.column.hideInspector"),
            show: t("app.column.showInspector"),
            resize: t("app.column.resizeInspector"),
          }}
        >
          <Still when={!loaded}>
            <Region id="inspector" />
          </Still>
        </SideColumn>
      </div>
      <div className="rde-workspace-timeline">
        <Still when={!loaded}>
          <Region id="timeline" />
        </Still>
      </div>
    </div>
  );
}
