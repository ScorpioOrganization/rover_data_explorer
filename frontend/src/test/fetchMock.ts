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

/** An answer whose headers and first bytes arrive, and then `error` in place of the rest. */
export function brokenBody(error: unknown, status = 200): Response {
  let sent = false;
  const body = new ReadableStream({
    pull(stream) {
      if (sent) stream.error(error);
      else stream.enqueue(new Uint8Array(16));
      sent = true;
    },
  });
  return new Response(body, { status });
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
