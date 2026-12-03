import { createElement, Fragment, useSyncExternalStore, type FC } from "react";

// Extension points of the shell: feature folders register the component of a screen region and
// hooks that run while a session is open (from their register.ts, see plugins.ts).

export type RegionId = "datatree" | "docking" | "inspector" | "conditionbar" | "timeline";

const regions = new Map<RegionId, FC>();
let sessionEffects: readonly { key: string; id: string; hook: () => void }[] = [];
let serial = 0;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Sets the component of a region; the last registration wins. */
export function registerRegion(id: RegionId, component: FC): void {
  regions.set(id, component);
  notify();
}

/** Renders the component registered for `id`, or nothing. */
export function Region(p: { id: RegionId }) {
  const component = useSyncExternalStore(subscribe, () => regions.get(p.id));
  return component ? createElement(component) : null;
}

/** Adds a hook that runs while a session is open; the same id replaces the earlier hook. */
export function registerSessionEffect(id: string, hook: () => void): void {
  serial += 1;
  sessionEffects = [
    ...sessionEffects.filter((e) => e.id !== id),
    { key: `${id}#${serial}`, id, hook },
  ];
  notify();
}

// One host per hook, so the number of hooks of a component never changes; a replaced hook gets a
// new key and so a new host.
function EffectHost(p: { hook: () => void }) {
  p.hook();
  return null;
}

/** Runs every registered session effect; rendered once by WorkspaceScreen (M2.11). */
export function SessionEffects() {
  const effects = useSyncExternalStore(subscribe, () => sessionEffects);
  return createElement(
    Fragment,
    null,
    effects.map((e) => createElement(EffectHost, { key: e.key, hook: e.hook })),
  );
}
