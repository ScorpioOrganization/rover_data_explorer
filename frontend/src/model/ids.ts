// Ids of views and conditions.

/**
 * A random version 4 UUID. crypto.randomUUID exists only in secure contexts (https, or http to
 * localhost); the app is also served over plain http to other host names (allowed_hosts, decision
 * 0017), where only crypto.getRandomValues is there, so the UUID is built from its bytes then.
 */
export function newId(): string {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const b = globalThis.crypto.getRandomValues(new Uint8Array(16));
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40; // version 4
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80; // variant 10
  const hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
