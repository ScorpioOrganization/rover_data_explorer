// Client of the RDE server REST API (/api/v1). One function per endpoint.

export interface Health {
  status: "ok";
  version: string;
}

/** GET /api/v1/health. Throws when the server answers with a non 2xx status. */
export async function getHealth(): Promise<Health> {
  const response = await fetch("/api/v1/health");
  if (!response.ok) {
    throw new Error(`GET /api/v1/health failed: ${response.status}`);
  }
  return (await response.json()) as Health;
}
