export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", {
    dateStyle: "medium",
    timeStyle: "short",
  });
}

/** YYYY-MM-DD for the current local date, for date <input> defaults. */
export function todayInputValue(): string {
  return isoToDateInput(new Date().toISOString());
}

/**
 * Turn a date <input> value (YYYY-MM-DD) into the ISO timestamp we store.
 * Anchored at local noon so the calendar date never shifts across time zones.
 */
export function dateInputToIso(date: string): string {
  return new Date(`${date}T12:00:00`).toISOString();
}

/** The local calendar date (YYYY-MM-DD) of a stored timestamp, for a date <input>. */
export function isoToDateInput(iso: string): string {
  const d = new Date(iso);
  const offset = d.getTimezoneOffset();
  return new Date(d.getTime() - offset * 60_000).toISOString().slice(0, 10);
}
