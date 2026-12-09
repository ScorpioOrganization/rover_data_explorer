// The open session in the header: its name and start time; a click goes back to the picker.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { listSessions } from "../../data/api";
import { formatDateTime } from "../../model/time";
import { SESSIONS_QUERY_KEY } from "../sessions/useSessions";
import { useSessionStore } from "../stores/sessionStore";
import { useTimeStore } from "../stores/timeStore";
import { Chip } from "../ui";

/**
 * Name (of the session list; the key while the list is not loaded or does not have it) and start
 * time of the session `sessionKey`. The start is the schema's `start_ns`, shown local or UTC as
 * the timeline's UTC switch says (formatDateTime), so it matches the timeline and the axes; the
 * `start_local` of the name is rover local time and may differ by the rover's zone offset. No
 * start while the schema of that session is not loaded.
 */
export function SessionChip(p: { sessionKey: string; onClick(): void }) {
  const { t } = useTranslation();
  // the list of the picker (same query), so the chip costs no extra request
  const list = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: listSessions });
  const session = list.data?.find((s) => s.key === p.sessionKey);
  const schema = useSessionStore((s) => s.schema);
  const utc = useTimeStore((s) => s.utc);
  const start =
    schema && schema.session_key === p.sessionKey ? formatDateTime(schema.start_ns, utc) : null;
  return (
    <Chip
      tone="accent"
      className="rde-session-chip"
      title={t("app.session.change")}
      onClick={p.onClick}
    >
      <span className="rde-mono">{session?.name ?? p.sessionKey}</span>
      {start && <span className="rde-mono rde-session-chip-start">{start}</span>}
    </Chip>
  );
}
