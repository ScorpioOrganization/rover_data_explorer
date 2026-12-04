// A stubbed fetch for tests: answers by method and path, records every call.
import { vi } from "vitest";

export interface FetchCall {
  method: string;
  /** Path with the query string, as the client asked for it. */
  url: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
  signal: AbortSignal | undefined;
}

type Handler = (call: FetchCall) => Response | Promise<Response>;

/** A JSON error body as the server sends it. */
export function apiErrorResponse(status: number, code: string): Response {
  return Response.json({ error: { code, message: `test ${code}` } }, { status });
}

/**
 * Stubs the global fetch. `routes` maps "<METHOD> <path>" (path without the query) to a handler;
 * a request without a route gets 404 not_found. Returns the recorded calls.
 */
export function mockFetch(routes: Record<string, Handler>): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const parsed = new URL(input, "http://localhost");
      const text = typeof init?.body === "string" ? init.body : undefined;
      const call: FetchCall = {
        method,
        url: input,
        path: parsed.pathname,
        query: parsed.searchParams,
        body: text === undefined ? undefined : JSON.parse(text),
        signal: init?.signal ?? undefined,
      };
      calls.push(call);
      const handler = routes[`${method} ${parsed.pathname}`];
      return handler ? handler(call) : apiErrorResponse(404, "not_found");
    }),
  );
  return { calls };
}
