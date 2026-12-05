// The open session in the header: its name and start time; a click goes back to the picker.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { listSessions } from "../../data/api";
import { formatStartLocal } from "../sessions/badges";
import { SESSIONS_QUERY_KEY } from "../sessions/useSessions";
import { Chip } from "../ui";

/**
 * Name and start time (`start_local` of the session list) of the session `sessionKey`; the key
 * while the list is not loaded or does not have it.
 */
export function SessionChip(p: { sessionKey: string; onClick(): void }) {
  const { t } = useTranslation();
  // the list of the picker (same query), so the chip costs no extra request
  const list = useQuery({ queryKey: SESSIONS_QUERY_KEY, queryFn: listSessions });
  const session = list.data?.find((s) => s.key === p.sessionKey);
  const start = formatStartLocal(session?.start_local ?? null);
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
