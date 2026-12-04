import { describe, expect, it } from "vitest";
import { ApiError } from "./api";
import { createQueryClient, queryClient } from "./queryClient";

type RetryFn = (failureCount: number, error: unknown) => boolean;

describe("queryClient", () => {
  it("retries server and network failures twice, never request errors", () => {
    const retry = createQueryClient().getDefaultOptions().queries?.retry as RetryFn;
    expect(retry(0, new ApiError(400, "unknown_field", ""))).toBe(false);
    expect(retry(0, new ApiError(404, "session_not_found", ""))).toBe(false);
    expect(retry(0, new ApiError(500, "internal", ""))).toBe(true);
    expect(retry(1, new ApiError(0, "network", ""))).toBe(true);
    expect(retry(2, new ApiError(503, "unknown", ""))).toBe(false);
    expect(retry(0, new Error("bad arrow"))).toBe(false);
    // status 0 errors of the client side (load() of a newer workspace) are never retried
    expect(retry(0, new ApiError(0, "unsupported_version", ""))).toBe(false);
    expect(retry(0, new ApiError(0, "unknown", ""))).toBe(false);
  });

  it("keeps results of a session until they are invalidated", () => {
    const q = queryClient.getDefaultOptions().queries;
    expect(q?.staleTime).toBe(Infinity);
    expect(q?.refetchOnWindowFocus).toBe(false);
  });
});
