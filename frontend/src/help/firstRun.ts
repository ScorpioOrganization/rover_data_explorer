// Whether the tour was already shown in this browser. A convenience only: storage can be blocked
// or full, and then the tour is simply offered again.
const KEY = "rde.help.tourSeen";

export function hasSeenTour(): boolean {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

export function markTourSeen(): void {
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // blocked or full storage: nothing to remember
  }
}
