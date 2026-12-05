// The screen of the app, kept in the URL hash so a bookmark or a reload opens the same session:
// "#/sessions" (or no hash) is the session picker, "#/session/<key>" the workspace of a session.
export type Route = { screen: "sessions" } | { screen: "workspace"; key: string };

const SESSION_PREFIX = "#/session/";

/** The route of a location hash; anything unknown is the session picker. */
export function parseRoute(hash: string): Route {
  if (hash.startsWith(SESSION_PREFIX)) {
    const raw = hash.slice(SESSION_PREFIX.length);
    let key: string;
    try {
      key = decodeURIComponent(raw);
    } catch {
      return { screen: "sessions" };
    }
    if (key !== "") return { screen: "workspace", key };
  }
  return { screen: "sessions" };
}

/** The location hash of a route. */
export function routeHash(r: Route): string {
  return r.screen === "workspace"
    ? `${SESSION_PREFIX}${encodeURIComponent(r.key)}`
    : "#/sessions";
}
