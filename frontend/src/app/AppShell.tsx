import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getHealth } from "../data/api";

type ServerState = { kind: "loading" } | { kind: "ok"; version: string } | { kind: "unreachable" };

export function AppShell() {
  const { t } = useTranslation();
  const [server, setServer] = useState<ServerState>({ kind: "loading" });

  useEffect(() => {
    let cancelled = false;
    getHealth().then(
      (health) => {
        if (!cancelled) setServer({ kind: "ok", version: health.version });
      },
      () => {
        if (!cancelled) setServer({ kind: "unreachable" });
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <header className="rde-header">
      <h1>{t("app.title")}</h1>
      {server.kind === "ok" && (
        <span className="rde-server-version">
          {t("app.serverVersion", { version: server.version })}
        </span>
      )}
      {server.kind === "unreachable" && (
        <span className="rde-server-version" data-error="true">
          {t("app.serverUnreachable")}
        </span>
      )}
    </header>
  );
}
