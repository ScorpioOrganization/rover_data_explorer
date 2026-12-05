// The app: header, then the session picker or the workspace of a session, chosen by the location
// hash (route.ts), so a reload or a bookmark opens the same screen.
import { useCallback, useEffect, useState } from "react";
import { SessionPicker } from "../sessions/SessionPicker";
import { useIngestFeed } from "../sessions/useSessions";
import { Header } from "./Header";
import { parseRoute, routeHash, type Route } from "./route";
import "./shell.css";
import { WorkspaceScreen } from "./WorkspaceScreen";

export function Shell() {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));

  useEffect(() => {
    const onHash = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const navigate = useCallback((r: Route) => {
    const hash = routeHash(r);
    if (window.location.hash !== hash) window.location.hash = hash;
    setRoute(r);
  }, []);

  // ingest progress of every session, for the picker and the workspace alike
  useIngestFeed();

  return (
    <div className="rde-shell">
      <Header route={route} onNavigate={navigate} />
      {route.screen === "workspace" ? (
        <WorkspaceScreen key={route.key} sessionKey={route.key} onNavigate={navigate} />
      ) : (
        <SessionPicker onOpen={(key) => navigate({ screen: "workspace", key })} />
      )}
    </div>
  );
}
