// The react-query client of the app. Query results of an ingested session do not change, so they
// stay fresh until invalidated; failed requests are retried only for server and network errors.
import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "./api";

/** Retries after a failure: at most 2, only for 5xx answers and code "network". */
const MAX_RETRIES = 2;

function shouldRetry(failureCount: number, error: unknown): boolean {
  if (failureCount >= MAX_RETRIES || !(error instanceof ApiError)) return false;
  // status 0 is also used for errors of the client side (unsupported_version, unknown): only
  // "network" means the server could not be reached.
  return error.code === "network" || error.status >= 500;
}

/** A new client with the app's defaults (tests use one per test). */
export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: shouldRetry,
        staleTime: Infinity,
        refetchOnWindowFocus: false,
      },
    },
  });
}

/** The client of the app, given to QueryClientProvider by main.tsx (M2.11). */
export const queryClient = createQueryClient();
