import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventMessage } from "../model/generated/EventMessage";
import { subscribeIngest, subscribeOpen } from "./events";

// Stand-in for the browser WebSocket: tests open, feed and drop it by hand.
class FakeSocket {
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
}

const sockets = () => FakeSocket.instances;
const last = () => sockets()[sockets().length - 1]!;

function message(key: string, event: EventMessage["event"]): string {
  return JSON.stringify({ session_key: key, event } satisfies EventMessage);
}

let unsubs: (() => void)[] = [];

beforeEach(() => {
  FakeSocket.instances = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.useFakeTimers();
});

afterEach(() => {
  for (const u of unsubs) u();
  unsubs = [];
  vi.useRealTimers();
});

describe("events", () => {
  it("shares one socket and reconnects after close", () => {
    unsubs.push(subscribeIngest("a", () => {}));
    unsubs.push(subscribeIngest("*", () => {}));
    expect(sockets()).toHaveLength(1);
    expect(last().url).toBe(`ws://${location.host}/api/v1/events`);

    last().open();
    last().drop();
    vi.advanceTimersByTime(999);
    expect(sockets()).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sockets()).toHaveLength(2);

    // failing again without an open: 2 s, then 5 s, then 5 s
    last().drop();
    vi.advanceTimersByTime(1999);
    expect(sockets()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets()).toHaveLength(3);
    last().drop();
    vi.advanceTimersByTime(5000);
    expect(sockets()).toHaveLength(4);
    last().drop();
    vi.advanceTimersByTime(5000);
    expect(sockets()).toHaveLength(5);

    // an open resets the backoff to 1 s
    last().open();
    last().drop();
    vi.advanceTimersByTime(1000);
    expect(sockets()).toHaveLength(6);
  });

  it("tells open subscribers on the first open and when a dropped socket opens again", () => {
    const opened = vi.fn();
    unsubs.push(subscribeIngest("*", () => {}));
    const off = subscribeOpen(opened);
    expect(opened).not.toHaveBeenCalled();
    last().open();
    expect(opened).toHaveBeenCalledTimes(1);
    last().drop();
    vi.advanceTimersByTime(1000);
    expect(opened).toHaveBeenCalledTimes(1);
    // a failed attempt, then a successful one: one call
    last().drop();
    vi.advanceTimersByTime(2000);
    last().open();
    expect(opened).toHaveBeenCalledTimes(2);
    off();
    last().drop();
    vi.advanceTimersByTime(1000);
    last().open();
    expect(opened).toHaveBeenCalledTimes(2);
  });

  it("closes the socket and stops reconnecting after the last unsubscribe", () => {
    const one = subscribeIngest("a", () => {});
    const two = subscribeIngest("b", () => {});
    one();
    expect(last().closed).toBe(false);
    two();
    expect(last().closed).toBe(true);
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(1);

    // a later subscribe opens a new socket
    unsubs.push(subscribeIngest("a", () => {}));
    expect(sockets()).toHaveLength(2);
    last().drop();
    unsubs.pop()!();
    vi.advanceTimersByTime(10_000);
    expect(sockets()).toHaveLength(2);
  });

  it("delivers only events of the subscribed key", () => {
    const a = vi.fn();
    const b = vi.fn();
    const all = vi.fn();
    unsubs.push(subscribeIngest("a", a), subscribeIngest("b", b), subscribeIngest("*", all));
    last().open();
    last().receive(message("a", { type: "progress", fraction: 0.5 }));
    expect(a).toHaveBeenCalledExactlyOnceWith({ type: "progress", fraction: 0.5 }, "a");
    expect(all).toHaveBeenCalledExactlyOnceWith({ type: "progress", fraction: 0.5 }, "a");
    expect(b).not.toHaveBeenCalled();
    last().receive(message("c", { type: "finished", ok: true }));
    expect(all).toHaveBeenLastCalledWith({ type: "finished", ok: true }, "c");
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("ignores messages that are not event JSON", () => {
    const all = vi.fn();
    unsubs.push(subscribeIngest("*", all));
    last().receive("not json");
    last().receive(JSON.stringify({ hello: 1 }));
    expect(all).not.toHaveBeenCalled();
  });

  it("one failing subscriber does not stop the others", () => {
    const good = vi.fn();
    unsubs.push(
      subscribeIngest("a", () => {
        throw new Error("boom");
      }),
      subscribeIngest("a", good),
    );
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    last().receive(message("a", { type: "started", entries: 0 }));
    expect(good).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});
