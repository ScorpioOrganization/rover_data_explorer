// State of the help sheet and the tour. Not saved with the workspace; only "tour seen" is kept,
// per browser (firstRun.ts).
import { create } from "zustand";
import { markTourSeen } from "./firstRun";
import type { HelpSectionId } from "./sections";
import { TOUR_STEPS } from "./tourSteps";

interface HelpState {
  sheetOpen: boolean;
  /** The section the sheet was opened at, null for the top. */
  section: HelpSectionId | null;
  /** Counts the calls of openSheet, so that asking for the same section again scrolls again. */
  sheetRequest: number;
  /** Index in TOUR_STEPS, null while no tour runs. */
  tourStep: number | null;
  openSheet(section?: HelpSectionId): void;
  closeSheet(): void;
  toggleSheet(): void;
  /** Starts at the first step and closes the sheet, which would cover the page. */
  startTour(): void;
  /** The next step; on the last one the tour ends. */
  next(): void;
  back(): void;
  /** Ends the tour and marks it seen. */
  endTour(): void;
}

export const useHelpStore = create<HelpState>()((set, get) => ({
  sheetOpen: false,
  section: null,
  sheetRequest: 0,
  tourStep: null,
  openSheet: (section) =>
    set((s) => ({ sheetOpen: true, section: section ?? null, sheetRequest: s.sheetRequest + 1 })),
  closeSheet: () => set({ sheetOpen: false, section: null }),
  toggleSheet: () => (get().sheetOpen ? get().closeSheet() : get().openSheet()),
  startTour: () => set({ sheetOpen: false, section: null, tourStep: 0 }),
  next: () => {
    const step = get().tourStep;
    if (step === null) return;
    if (step >= TOUR_STEPS.length - 1) get().endTour();
    else set({ tourStep: step + 1 });
  },
  back: () => {
    const step = get().tourStep;
    if (step !== null && step > 0) set({ tourStep: step - 1 });
  },
  endTour: () => {
    markTourSeen();
    set({ tourStep: null });
  },
}));
