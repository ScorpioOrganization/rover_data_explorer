// The open session (key, schema, schema context) and the ingest progress of every session, fed
// from the events socket through onIngestEvent.
import { create } from "zustand";
import { getSchema } from "../../data/api";
import type { IngestEvent } from "../../model/generated/IngestEvent";
import type { SessionSchema } from "../../model/generated/SessionSchema";
import type { SessionWarning } from "../../model/generated/SessionWarning";
import { makeSchemaContext, type SchemaContext } from "../../model/schemaContext";

/** Ingest progress of one session key. */
export interface IngestProgress {
  /** The last Progress.fraction; 0 on Started (Started.entries is 0 for archives). */
  progress: number;
  /** The Warning events of the job. */
  warnings: SessionWarning[];
  /** Set by the one Finished event of the job. */
  finished?: boolean;
  ok?: boolean;
}

export interface SessionState {
  key: string | null;
  schema: SessionSchema | null;
  ctx: SchemaContext | null;
  ingest: Record<string, IngestProgress>;
  /** Opens a session: key at once, schema and ctx when loaded. Rejects with the ApiError. */
  open(key: string): Promise<void>;
  close(): void;
  onIngestEvent(key: string, e: IngestEvent): void;
}

const fresh = (): IngestProgress => ({ progress: 0, warnings: [] });

export const useSessionStore = create<SessionState>()((set, get) => ({
  key: null,
  schema: null,
  ctx: null,
  ingest: {},
  async open(key) {
    set({ key, schema: null, ctx: null });
    let schema: SessionSchema;
    try {
      schema = await getSchema(key);
    } catch (e) {
      if (get().key === key && get().schema === null) set({ key: null });
      throw e;
    }
    // A later open or a close in the meantime wins.
    if (get().key !== key) return;
    set({ schema, ctx: makeSchemaContext(schema) });
  },
  close() {
    set({ key: null, schema: null, ctx: null });
  },
  onIngestEvent(key, e) {
    const before = get().ingest[key] ?? fresh();
    let next: IngestProgress;
    switch (e.type) {
      case "started":
        next = fresh();
        break;
      case "progress":
        next = { ...before, progress: e.fraction };
        break;
      case "warning":
        next = { ...before, warnings: [...before.warnings, e.warning] };
        break;
      case "finished":
        next = { ...before, finished: true, ok: e.ok };
        break;
      case "entry_done":
        next = { ...before }; // a new object at every event: settleLostIngests compares them
        break;
    }
    set({ ingest: { ...get().ingest, [key]: next } });
  },
}));
