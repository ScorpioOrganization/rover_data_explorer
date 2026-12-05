// The events WebSocket (/api/v1/events): one shared socket for every subscriber, opened by the
// first subscribe and closed after the last unsubscribe. A dropped socket reconnects after 1 s,
// then 2 s, then every 5 s; a successful open starts over at 1 s. Events sent while the socket is
// down are lost, so subscribeReconnect tells the UI when to reload what events would have updated.
import type { EventMessage } from "../model/generated/EventMessage";
import type { IngestEvent } from "../model/generated/IngestEvent";

type Callback = (e: IngestEvent, sessionKey: string) => void;

/** Reconnect delays in ms; the last one repeats. */
const BACKOFF_MS = [1000, 2000, 5000];

const subscribers = new Map<string, Set<Callback>>();
let socket: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;
/** A socket dropped since the last successful open: the next open is a reconnect. */
let dropped = false;
const reconnectListeners = new Set<() => void>();

function subscriberCount(): number {
  let n = 0;
  for (const set of subscribers.values()) n += set.size;
  return n;
}

function isEventMessage(v: unknown): v is EventMessage {
  const m = v as Partial<EventMessage> | null;
  return (
    typeof m === "object" &&
    m !== null &&
    typeof m.session_key === "string" &&
    typeof m.event === "object" &&
    m.event !== null &&
    typeof (m.event as { type?: unknown }).type === "string"
  );
}

function deliver(data: unknown): void {
  if (typeof data !== "string") return;
  let msg: unknown;
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  if (!isEventMessage(msg)) return;
  const targets = [
    ...(subscribers.get(msg.session_key) ?? []),
    ...(msg.session_key === "*" ? [] : (subscribers.get("*") ?? [])),
  ];
  for (const cb of targets) {
    try {
      cb(msg.event, msg.session_key);
    } catch (e) {
      console.error("ingest event subscriber failed", e);
    }
  }
}

function connect(): void {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const ws = new WebSocket(`${scheme}://${location.host}/api/v1/events`);
  socket = ws;
  ws.onopen = () => {
    attempt = 0;
    if (!dropped) return;
    dropped = false;
    for (const cb of [...reconnectListeners]) {
      try {
        cb();
      } catch (e) {
        console.error("reconnect subscriber failed", e);
      }
    }
  };
  ws.onmessage = (e) => deliver(e.data);
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    if (subscriberCount() === 0) return;
    dropped = true;
    const delay = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
    attempt += 1;
    retry = setTimeout(() => {
      retry = null;
      if (subscriberCount() > 0 && socket === null) connect();
    }, delay);
  };
}

function disconnect(): void {
  if (retry !== null) clearTimeout(retry);
  retry = null;
  attempt = 0;
  dropped = false;
  const ws = socket;
  socket = null;
  if (ws) {
    ws.onclose = null;
    ws.onmessage = null;
    ws.onopen = null;
    ws.close();
  }
}

/**
 * Calls `cb` for every ingest event of the session `key` (the key the client posted), or of
 * every session for "*". Returns the unsubscribe function.
 */
export function subscribeIngest(key: string | "*", cb: Callback): () => void {
  let set = subscribers.get(key);
  if (!set) {
    set = new Set();
    subscribers.set(key, set);
  }
  // A wrapper per subscription, so the same function subscribed twice is two subscriptions.
  const entry: Callback = (e, k) => cb(e, k);
  set.add(entry);
  if (socket === null && retry === null) connect();
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    set.delete(entry);
    if (set.size === 0) subscribers.delete(key);
    if (subscriberCount() === 0) disconnect();
  };
}

/**
 * Calls `cb` each time the socket opens again after it dropped (not on the first open); events of
 * the time in between are lost. Does not open or keep the socket by itself. Returns the
 * unsubscribe function.
 */
export function subscribeReconnect(cb: () => void): () => void {
  const entry = () => cb();
  reconnectListeners.add(entry);
  return () => {
    reconnectListeners.delete(entry);
  };
}
