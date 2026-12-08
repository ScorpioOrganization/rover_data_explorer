import { useTranslation } from "react-i18next";
import type { SessionSummary } from "../../model/generated/SessionSummary";
import type { SessionWarning } from "../../model/generated/SessionWarning";
import { formatDuration } from "../../model/time";
import type { IngestProgress } from "../stores/sessionStore";
import { Button } from "../ui";
import { errorText } from "../ui/errorText";
import { formatMiB, formatStartLocal, sessionBadges } from "./badges";

/** What the cache column shows: the server status, or the live progress of a running ingest. */
export type RowStatus =
  | { type: "not_ingested" }
  | { type: "ingesting"; progress: number }
  | { type: "ingested" }
  | { type: "stale" }
  | { type: "failed"; code: string; reason: string };

/**
 * The status of a row: a job the events show running wins (its progress is the byte fraction
 * of the Progress events, 0 after Started), else the status of the list.
 */
export function rowStatus(s: SessionSummary, live: IngestProgress | undefined): RowStatus {
  if (live && !live.finished) return { type: "ingesting", progress: live.progress };
  return s.status;
}

/** Percent 0 to 100 of a fraction; anything not finite counts as 0. */
function percent(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  return Math.round(Math.min(1, Math.max(0, fraction)) * 100);
}

function WarningText(p: { w: SessionWarning }) {
  const { t, i18n } = useTranslation();
  const key = `sessions.warning.${p.w.code}`;
  const opts = { count: p.w.count, detail: p.w.detail };
  return (
    <li>
      {/^\w+$/.test(p.w.code) && i18n.exists(key)
        ? t(key, opts)
        : t("sessions.warningUnknown", { code: p.w.code, count: p.w.count })}
    </li>
  );
}

function StatusCell(p: { status: RowStatus; pending: boolean }) {
  const { t } = useTranslation();
  const s = p.status;
  switch (s.type) {
    case "not_ingested":
      return <span>{t("sessions.status.not_ingested")}</span>;
    case "ingesting": {
      const pct = percent(s.progress);
      return (
        <span className="rde-session-status">
          <span>{t("sessions.status.ingesting")}</span>
          <span
            className="rde-progress"
            role="progressbar"
            aria-label={t("sessions.progress")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct}
          >
            <span className="rde-progress-bar" style={{ width: `${pct}%` }} />
          </span>
          <span className="rde-mono">{t("sessions.percent", { percent: pct })}</span>
          {p.pending && <span className="rde-session-hint">{t("sessions.openPending")}</span>}
        </span>
      );
    }
    case "ingested":
      return <span>{t("sessions.status.ingested")}</span>;
    case "stale":
      return <span data-tone="warn">{t("sessions.status.stale")}</span>;
    case "failed":
      // The translated status and the text of the error code (errors.<code>, ruling R-M2-13) are
      // the message. The reason is raw backend text, only a muted diagnostic line below them.
      return (
        <span className="rde-session-status rde-session-failed" data-tone="error">
          <span>{t("sessions.status.failed")}</span>
          <span className="rde-session-error">{errorText(s)}</span>
          {s.reason && (
            <small className="rde-session-diagnostic rde-mono" title={s.reason}>
              {s.reason}
            </small>
          )}
        </span>
      );
  }
}

/** One session of the picker: a table row, and below it the warnings when expanded. */
export function SessionRow(p: {
  session: SessionSummary;
  live: IngestProgress | undefined;
  pending: boolean;
  expanded: boolean;
  columns: number;
  onToggleWarnings(): void;
  onOpen(): void;
  onIngest(): void;
  onRemove(): void;
}) {
  const { t } = useTranslation();
  const s = p.session;
  const status = rowStatus(s, p.live);
  const busy = status.type === "ingesting";
  const canOpen = status.type === "ingested" || status.type === "not_ingested";
  const canIngest =
    status.type === "not_ingested" || status.type === "stale" || status.type === "failed";
  const canRemove =
    status.type === "ingested" || status.type === "stale" || status.type === "failed";
  const none = t("sessions.none");
  const start = formatStartLocal(s.start_local);
  const voxels =
    s.has_voxels === null
      ? t("sessions.voxels.unknown")
      : s.has_voxels
        ? t("sessions.voxels.yes")
        : t("sessions.voxels.no");

  return (
    <>
      <tr className="rde-session-row" data-key={s.key}>
        <td className="rde-mono">{s.name}</td>
        <td className="rde-mono">{start ?? none}</td>
        <td className="rde-mono">
          {s.duration_s === null ? none : formatDuration(s.duration_s * 1e9)}
        </td>
        <td className="rde-mono">{t("sessions.sizeMiB", { size: formatMiB(s.size_bytes) })}</td>
        <td>
          <span className="rde-badges">
            {sessionBadges(s).map((b) => (
              <span key={b} className="rde-badge">
                {t(b)}
              </span>
            ))}
          </span>
        </td>
        <td className="rde-mono">{s.topic_count ?? none}</td>
        <td>{voxels}</td>
        <td>
          <StatusCell status={status} pending={p.pending} />
        </td>
        <td>
          <span className="rde-session-actions">
            {s.warnings.length > 0 && (
              <Button
                variant="ghost"
                aria-expanded={p.expanded}
                onClick={p.onToggleWarnings}
                className="rde-session-warning-toggle"
              >
                {t("sessions.warnings", { count: s.warnings.length })}
              </Button>
            )}
            {canOpen && (
              <Button variant="primary" disabled={p.pending} onClick={p.onOpen}>
                {t("sessions.action.open")}
              </Button>
            )}
            {canIngest && (
              <Button disabled={busy || p.pending} onClick={p.onIngest}>
                {t("sessions.action.ingest")}
              </Button>
            )}
            {canRemove && <Button onClick={p.onRemove}>{t("sessions.action.remove")}</Button>}
          </span>
        </td>
      </tr>
      {p.expanded && (
        <tr className="rde-session-warnings">
          <td colSpan={p.columns}>
            <ul>
              {s.warnings.map((w, i) => (
                <WarningText key={`${w.code}-${i}`} w={w} />
              ))}
            </ul>
          </td>
        </tr>
      )}
    </>
  );
}
