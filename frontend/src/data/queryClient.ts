// The react-query client of the app. Query results of an ingested session do not change, so they
// stay fresh until invalidated; failed requests are retried only for server and network errors.
import { QueryClient } from "@tanstack/react-query";
import { isTransient } from "./api";

/** Retries after a failure: at most 2, only for 5xx answers and code "network". */
const MAX_RETRIES = 2;

function shouldRetry(failureCount: number, error: unknown): boolean {
  return failureCount < MAX_RETRIES && isTransient(error);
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
