// Which builder dialog is open. The menus (src/help/register.ts) and the start panel open one;
// BuilderDialogs shows it inside the workspace of the open session.
import { create } from "zustand";

export type BuilderDialog = "guided" | "template";

interface BuilderDialogState {
  /** The workspace of a session is on the page and loaded. (sessionStore.key stays set on the picker.) */
  ready: boolean;
  open: BuilderDialog | null;
}

export const useBuilderDialogs = create<BuilderDialogState>()(() => ({
  ready: false,
  open: null,
}));

/** Opens a dialog; does nothing without the workspace of a session. */
export function openBuilderDialog(open: BuilderDialog): void {
  if (useBuilderDialogs.getState().ready) useBuilderDialogs.setState({ open });
}

export function closeBuilderDialog(): void {
  useBuilderDialogs.setState({ open: null });
}
