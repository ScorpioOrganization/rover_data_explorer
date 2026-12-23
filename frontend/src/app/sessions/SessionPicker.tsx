import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getHealth, removeFromCache, startIngest } from "../../data/api";
import { hasSeenTour } from "../../help/firstRun";
import { i18nKey } from "../../i18n/keys";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import { forgetWorkspace } from "../persistence/useWorkspacePersistence";
import { useSessionStore } from "../stores/sessionStore";
import { Button, Dialog, errorText, HelpPopover, TextInput, useToast } from "../ui";
import { openSampleAndTour } from "../sample";
import { ingestToEnd } from "./ingestToEnd";
import { SessionRow } from "./SessionRow";
import "./sessions.css";
import { WelcomeCard } from "./WelcomeCard";
import { refreshSessions, reloadSessions, useSessions } from "./useSessions";

const START_COLUMN = i18nKey.t("sessions.column.start");
const COLUMNS = [
  i18nKey.t("sessions.column.name"),
  START_COLUMN,
  i18nKey.t("sessions.column.duration"),
  i18nKey.t("sessions.column.size"),
  i18nKey.t("sessions.column.format"),
  i18nKey.t("sessions.column.topics"),
  i18nKey.t("sessions.column.voxels"),
  i18nKey.t("sessions.column.status"),
  i18nKey.t("sessions.column.actions"),
] as const;

/**
 * The session picker: the data folder, a search box and one row per session of the server with
 * its cache status and actions. `onOpen` is called with the key of an ingested session to open.
 */
export function SessionPicker(p: { onOpen(key: string): void }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const toast = useToast();
  const health = useQuery({ queryKey: ["health"], queryFn: getHealth });
  const { sessions, loading, error } = useSessions();
  const ingest = useSessionStore((s) => s.ingest);
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<SessionSummary | null>(null);

  // Latest onOpen, and the waits of "open after ingest" (ended on unmount).
  const onOpen = useRef(p.onOpen);
  useEffect(() => {
    onOpen.current = p.onOpen;
  });
  const waits = useRef(new Map<string, AbortController>());
  useEffect(() => {
    const map = waits.current;
    return () => {
      for (const wait of map.values()) wait.abort();
      map.clear();
    };
  }, []);

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return needle ? sessions.filter((s) => s.name.toLowerCase().includes(needle)) : sessions;
  }, [sessions, search]);

  const setIn = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };

  const postIngest = async (key: string) => {
    await startIngest(key);
    void refreshSessions(client);
  };

  const runIngest = (key: string) =>
    postIngest(key).catch((e: unknown) => toast.show(errorText(e), "error"));

  /**
   * Ingests a session, then opens it when the list loaded after the end of the job (reloadSessions,
   * not a fetch that was already running) shows the key ingested. When the files changed meanwhile
   * the new cache has another key: the picker stays and the list shows the new row.
   */
  const ingestThenOpen = async (key: string) => {
    if (waits.current.has(key)) return;
    const wait = new AbortController();
    waits.current.set(key, wait);
    setPending((s) => setIn(s, key, true));
    try {
      await ingestToEnd(key, wait.signal, () => postIngest(key));
    } catch (e) {
      toast.show(errorText(e), "error");
      return;
    } finally {
      waits.current.delete(key);
      setPending((s) => setIn(s, key, false));
    }
    if (wait.signal.aborted) return;
    const list = await reloadSessions(client).catch(() => []); // the list shows the error itself
    if (list.find((s) => s.key === key)?.status.type === "ingested") onOpen.current(key);
  };

  const open = (s: SessionSummary) => {
    if (s.status.type === "ingested") p.onOpen(s.key);
    else void ingestThenOpen(s.key);
  };

  const remove = async (s: SessionSummary) => {
    setRemoving(null);
    try {
      await removeFromCache(s.key);
      if (useSessionStore.getState().key === s.key) useSessionStore.getState().close();
      // the saved workspaces are gone: a close-save still pending must not bring one back
      forgetWorkspace(s.key);
    } catch (e) {
      toast.show(errorText(e), "error");
    }
    void refreshSessions(client);
  };

  const sample = sessions.find((s) => s.is_sample);
  const unreachable = error?.code === "network";

  return (
    <main className="rde-session-picker" data-panel="sessions">
      <div className="rde-session-toolbar">
        {health.data && (
          <span className="rde-mono">
            {t("sessions.dataFolder", { path: health.data.data_dir })}
          </span>
        )}
        <TextInput
          type="search"
          value={search}
          onChange={setSearch}
          label={t("sessions.search")}
          placeholder={t("sessions.search")}
        />
        <HelpPopover topic="panel.sessions" />
        {sample && (
          <Button onClick={() => (hasSeenTour() ? open(sample) : void openSampleAndTour())}>
            {t("start.openSample")}
          </Button>
        )}
      </div>
      {!loading && !error && <WelcomeCard hasSample={sample !== undefined} />}
      {unreachable ? (
        <p className="rde-session-message" data-tone="error">
          {t("app.serverUnreachable")}
        </p>
      ) : error ? (
        <p className="rde-session-message" data-tone="error">
          {errorText(error)}
        </p>
      ) : loading ? (
        <p className="rde-session-message">{t("sessions.loading")}</p>
      ) : sessions.length === 0 ? (
        <p className="rde-session-message">{t("sessions.empty")}</p>
      ) : shown.length === 0 ? (
        <p className="rde-session-message">{t("sessions.noMatch")}</p>
      ) : (
        <table className="rde-session-table">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th
                  key={c}
                  scope="col"
                  title={c === START_COLUMN ? t("sessions.startHint") : undefined}
                >
                  {t(c)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((s) => (
              <SessionRow
                key={s.key}
                session={s}
                live={ingest[s.key]}
                pending={pending.has(s.key)}
                expanded={expanded.has(s.key)}
                columns={COLUMNS.length}
                onToggleWarnings={() => setExpanded((e) => setIn(e, s.key, !e.has(s.key)))}
                onOpen={() => open(s)}
                onIngest={() => void runIngest(s.key)}
                onRemove={() => setRemoving(s)}
              />
            ))}
          </tbody>
        </table>
      )}
      <Dialog
        open={removing !== null}
        onClose={() => setRemoving(null)}
        title={t("sessions.remove.title")}
        footer={
          <>
            <Button onClick={() => setRemoving(null)}>{t("sessions.remove.cancel")}</Button>
            <Button variant="primary" onClick={() => removing && void remove(removing)}>
              {t("sessions.remove.confirm")}
            </Button>
          </>
        }
      >
        <p>{t("sessions.remove.body", { name: removing?.name ?? "" })}</p>
      </Dialog>
    </main>
  );
}
