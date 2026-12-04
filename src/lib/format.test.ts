import { describe, expect, it } from "vitest";
import { dateInputToIso, formatDate, isoToDateInput, todayInputValue } from "./format";

describe("todayInputValue", () => {
  it("returns a YYYY-MM-DD string for a date <input>", () => {
    expect(todayInputValue()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("formatDate", () => {
  it("formats an ISO timestamp into a readable US date", () => {
    // Noon UTC keeps the calendar day stable across typical time zones.
    const out = formatDate("2026-06-17T12:00:00Z");
    expect(out).toContain("2026");
    expect(out).toContain("Jun");
  });
});

describe("dateInputToIso", () => {
  it("anchors the picked date at local noon", () => {
    const d = new Date(dateInputToIso("2026-03-05"));
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(2); // March (0-based)
    expect(d.getDate()).toBe(5);
    expect(d.getHours()).toBe(12);
  });
});

describe("isoToDateInput", () => {
  it("round-trips dates picked in the app, including a DST change day", () => {
    for (const date of ["2026-01-01", "2026-03-08", "2026-11-01", "2026-12-31"]) {
      expect(isoToDateInput(dateInputToIso(date))).toBe(date);
    }
  });
  it("uses the local calendar date, not the UTC one", () => {
    // 23:30 local time on Jun 17 is already Jun 18 in UTC for zones west of
    // UTC; the input must still show the 17th.
    const lateEvening = new Date(2026, 5, 17, 23, 30).toISOString();
    expect(isoToDateInput(lateEvening)).toBe("2026-06-17");
  });
});
