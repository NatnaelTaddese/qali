import { useCallback, useState } from "react";

const STORAGE_KEY = "qali-all-day-expanded";

function readStored(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    // A private-mode localStorage throw keeps the band collapsed.
    return false;
  }
}

/** Whether the all-day band shows every lane. One setting, per device, like
 * the Mac app's: it stays as the user left it while they page through weeks
 * and across reloads, until they collapse it again. */
export function useAllDayExpanded(): [boolean, (expanded: boolean) => void] {
  const [expanded, setExpandedState] = useState(readStored);
  const setExpanded = useCallback((next: boolean) => {
    setExpandedState(next);
    try {
      if (next) localStorage.setItem(STORAGE_KEY, "1");
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Not persisted in private mode; the toggle still works for the visit.
    }
  }, []);
  return [expanded, setExpanded];
}
