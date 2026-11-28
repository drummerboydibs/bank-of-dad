import { describe, expect, it } from "vitest";
import { dateInputToIso } from "./format";
import {
  buildTransactionPatch,
  directionOf,
  editedLabel,
  toSignedCents,
  type EditableTransaction,
  type TransactionFormValues,
} from "./transactions";

describe("toSignedCents", () => {
  it("keeps money in positive", () => {
    expect(toSignedCents("in", 500)).toBe(500);
  });
  it("makes money out negative", () => {
    expect(toSignedCents("out", 500)).toBe(-500);
  });
  it("ignores the sign of the input amount", () => {
    expect(toSignedCents("in", -500)).toBe(500);
    expect(toSignedCents("out", -500)).toBe(-500);
  });
});

describe("directionOf", () => {
  it("reads a negative amount as money out", () => {
    expect(directionOf(-1)).toBe("out");
  });
  it("reads a positive amount as money in", () => {
    expect(directionOf(1)).toBe("in");
  });
});

describe("buildTransactionPatch", () => {
  const original: EditableTransaction = {
    amount_cents: -525,
    note: "Candy",
    occurred_at: dateInputToIso("2026-11-01"),
  };
  // The form as it opens for `original`.
  const unchanged: TransactionFormValues = {
    direction: "out",
    amount: "5.25",
    date: "2026-11-01",
    note: "Candy",
  };

  it("returns an empty patch when nothing changed", () => {
    expect(buildTransactionPatch(original, unchanged)).toEqual({ ok: true, patch: {} });
  });

  it("treats a reformatted but equal amount as unchanged", () => {
    expect(buildTransactionPatch(original, { ...unchanged, amount: "$5.25" })).toEqual({
      ok: true,
      patch: {},
    });
  });

  it("sends a changed amount with the direction's sign", () => {
    expect(buildTransactionPatch(original, { ...unchanged, amount: "7" })).toEqual({
      ok: true,
      patch: { amount_cents: -700 },
    });
  });

  it("flips the sign when the direction changes", () => {
    expect(buildTransactionPatch(original, { ...unchanged, direction: "in" })).toEqual({
      ok: true,
      patch: { amount_cents: 525 },
    });
  });

  it("trims the note and stores a blank note as null", () => {
    expect(buildTransactionPatch(original, { ...unchanged, note: "  Gum  " })).toEqual({
      ok: true,
      patch: { note: "Gum" },
    });
    expect(buildTransactionPatch(original, { ...unchanged, note: "   " })).toEqual({
      ok: true,
      patch: { note: null },
    });
  });

  it("does not resend a null note that is still blank", () => {
    expect(
      buildTransactionPatch({ ...original, note: null }, { ...unchanged, note: "" }),
    ).toEqual({ ok: true, patch: {} });
  });

  it("sends a changed date anchored at local noon", () => {
    expect(buildTransactionPatch(original, { ...unchanged, date: "2026-11-03" })).toEqual({
      ok: true,
      patch: { occurred_at: dateInputToIso("2026-11-03") },
    });
  });

  it("rejects a zero or unparseable amount", () => {
    for (const amount of ["", "0", "0.00", "abc", "1.234"]) {
      expect(buildTransactionPatch(original, { ...unchanged, amount })).toEqual({
        ok: false,
        error: "Enter an amount greater than $0.",
      });
    }
  });

  it("rejects a missing date", () => {
    expect(buildTransactionPatch(original, { ...unchanged, date: "" })).toEqual({
      ok: false,
      error: "Pick a date.",
    });
  });
});

describe("editedLabel", () => {
  it("is null for an entry that was never edited", () => {
    expect(editedLabel({ edited_at: null, edited_by_name: null })).toBeNull();
  });
  it("names the editor", () => {
    expect(editedLabel({ edited_at: "2026-11-02T12:00:00Z", edited_by_name: "Mom" })).toBe(
      "edited by Mom",
    );
  });
  it("falls back to plain 'edited' when the editor is unknown", () => {
    expect(editedLabel({ edited_at: "2026-11-02T12:00:00Z", edited_by_name: null })).toBe(
      "edited",
    );
  });
});
