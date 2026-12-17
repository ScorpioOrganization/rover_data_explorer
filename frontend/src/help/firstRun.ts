// Whether the tour was already shown in this browser. A convenience only: storage can be blocked
// or full, and then the tour is simply offered again after a reload.
const KEY = "rde.help.tourSeen";

/** Seen, but storage did not take it. */
let seenUnsaved = false;

export function hasSeenTour(): boolean {
  try {
    return seenUnsaved || localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function markTourSeen(): void {
  try {
    localStorage.setItem(KEY, "1");
    seenUnsaved = false;
  } catch {
    seenUnsaved = true;
  }
}
