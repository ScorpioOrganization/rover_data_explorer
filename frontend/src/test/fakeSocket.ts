// Stand-in for the browser WebSocket of the events socket (src/data/events.ts): tests open, feed
// and drop it by hand. install() stubs the global WebSocket and forgets earlier instances.
import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { EventMessage } from "../model/generated/EventMessage";
import type { IngestEvent } from "../model/generated/IngestEvent";

export class FakeSocket {
  static instances: FakeSocket[] = [];
  onopen: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  closed = false;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  open() {
    this.onopen?.(new Event("open"));
  }
  receive(data: string) {
    this.onmessage?.(new MessageEvent("message", { data }));
  }
  drop() {
    this.closed = true;
    this.onclose?.(new CloseEvent("close", { code: 1006 }));
  }

  static install(): void {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
  }

  /** The newest socket. */
  static last(): FakeSocket {
    const s = FakeSocket.instances[FakeSocket.instances.length - 1];
    if (!s) throw new Error("no socket was opened");
    return s;
  }
}

/** Delivers one ingest event of `key` on the newest socket, inside act(). */
export function sendIngestEvent(key: string, event: IngestEvent): void {
  const msg: EventMessage = { session_key: key, event };
  act(() => FakeSocket.last().receive(JSON.stringify(msg)));
}
