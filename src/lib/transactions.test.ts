import { describe, expect, it } from "vitest";
import { dateInputToIso } from "./format";
import {
  buildTransactionPatch,
  directionOf,
  editedLabel,
  entryTitle,
  matchesSearch,
  sumEntries,
  toSignedCents,
  transferLabel,
  validateTransfer,
  validateVoidReason,
  voidedLabel,
  VOID_REASON_MAX,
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
    expect(buildTransactionPatch({ ...original, note: null }, { ...unchanged, note: "" })).toEqual({
      ok: true,
      patch: {},
    });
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
    expect(editedLabel({ edited_at: "2026-11-02T12:00:00Z", edited_by_name: null })).toBe("edited");
  });
});

describe("voidedLabel", () => {
  it("is null for an entry that counts", () => {
    expect(voidedLabel({ voided_at: null, voided_by_name: null })).toBeNull();
    expect(voidedLabel({})).toBeNull();
  });
  it("names the parent who voided it", () => {
    expect(voidedLabel({ voided_at: "2026-11-02T12:00:00Z", voided_by_name: "Mom" })).toBe(
      "voided by Mom",
    );
  });
  it("falls back to plain 'voided' when the parent is unknown", () => {
    expect(voidedLabel({ voided_at: "2026-11-02T12:00:00Z", voided_by_name: null })).toBe("voided");
  });
});

describe("validateVoidReason", () => {
  it("trims the reason", () => {
    expect(validateVoidReason("  Entered twice  ")).toEqual({ ok: true, reason: "Entered twice" });
  });
  it("requires a reason", () => {
    for (const input of ["", "   ", "\n\t"]) {
      expect(validateVoidReason(input)).toEqual({
        ok: false,
        error: "Give a reason for voiding this entry.",
      });
    }
  });
  it("accepts the longest reason the database takes, and no longer", () => {
    expect(validateVoidReason("x".repeat(VOID_REASON_MAX)).ok).toBe(true);
    expect(validateVoidReason("x".repeat(VOID_REASON_MAX + 1))).toEqual({
      ok: false,
      error: "Keep the reason to 280 characters or fewer.",
    });
  });
  it("measures the length after trimming", () => {
    expect(validateVoidReason(`  ${"x".repeat(VOID_REASON_MAX)}  `).ok).toBe(true);
  });
});

describe("sumEntries", () => {
  it("splits money in from money out", () => {
    expect(
      sumEntries([{ amount_cents: 1000 }, { amount_cents: -250 }, { amount_cents: 500 }]),
    ).toEqual({ inc: 1500, out: -250, net: 1250 });
  });
  it("leaves voided entries out, like the database's balances", () => {
    expect(
      sumEntries([
        { amount_cents: 1000, voided_at: null },
        { amount_cents: 5000, voided_at: "2026-11-02T12:00:00Z" },
        { amount_cents: -250, voided_at: "2026-11-02T12:00:00Z" },
        { amount_cents: -100 },
      ]),
    ).toEqual({ inc: 1000, out: -100, net: 900 });
  });
  it("is all zeros for no entries", () => {
    expect(sumEntries([])).toEqual({ inc: 0, out: 0, net: 0 });
  });
  it("leaves out a transfer when both of its sides are listed", () => {
    expect(
      sumEntries([
        { amount_cents: 2000 },
        { amount_cents: -500, transfer_id: "t-1" },
        { amount_cents: 500, transfer_id: "t-1" },
      ]),
    ).toEqual({ inc: 2000, out: 0, net: 2000 });
  });
  it("counts one side of a transfer when only that side is listed", () => {
    expect(sumEntries([{ amount_cents: -500, transfer_id: "t-1" }])).toEqual({
      inc: 0,
      out: -500,
      net: -500,
    });
  });
  it("leaves out a voided transfer entirely", () => {
    const voided = "2026-11-02T12:00:00Z";
    expect(
      sumEntries([
        { amount_cents: -500, transfer_id: "t-1", voided_at: voided },
        { amount_cents: 500, transfer_id: "t-1", voided_at: voided },
      ]),
    ).toEqual({ inc: 0, out: 0, net: 0 });
  });
});

describe("transferLabel", () => {
  const leg = { note: null, transfer_id: "t-1", transfer_account_name: "Savings" };
  it("is null for an ordinary entry", () => {
    expect(transferLabel({ amount_cents: -500, note: null, transfer_id: null })).toBeNull();
  });
  it("says where money went on the outgoing side", () => {
    expect(transferLabel({ ...leg, amount_cents: -500 })).toBe("Transfer to Savings");
  });
  it("says where money came from on the incoming side", () => {
    expect(transferLabel({ ...leg, amount_cents: 500, transfer_account_name: "Spending" })).toBe(
      "Transfer from Spending",
    );
  });
  it("covers a transfer whose other account was deleted", () => {
    expect(transferLabel({ ...leg, amount_cents: -500, transfer_account_name: null })).toBe(
      "Transfer to a deleted account",
    );
  });
});

describe("entryTitle", () => {
  it("prefers the note", () => {
    expect(
      entryTitle({
        amount_cents: -500,
        note: "Bike fund",
        transfer_id: "t",
        transfer_account_name: "Savings",
      }),
    ).toBe("Bike fund");
  });
  it("describes a transfer without a note", () => {
    expect(
      entryTitle({
        amount_cents: -500,
        note: null,
        transfer_id: "t",
        transfer_account_name: "Savings",
      }),
    ).toBe("Transfer to Savings");
  });
  it("falls back to Deposit or Withdrawal", () => {
    expect(entryTitle({ amount_cents: 500, note: null })).toBe("Deposit");
    expect(entryTitle({ amount_cents: -500, note: "" })).toBe("Withdrawal");
  });
});

describe("validateTransfer", () => {
  const ok = { toAccountId: "acct-2", amount: "5", date: "2026-11-28", balanceCents: 1000 };

  it("accepts an amount up to the balance", () => {
    expect(validateTransfer(ok)).toEqual({ ok: true, cents: 500 });
    expect(validateTransfer({ ...ok, amount: "10.00" })).toEqual({ ok: true, cents: 1000 });
  });
  it("requires a destination account", () => {
    expect(validateTransfer({ ...ok, toAccountId: "" })).toEqual({
      ok: false,
      error: "Pick an account to move the money to.",
    });
  });
  it("rejects a zero or unparseable amount", () => {
    for (const amount of ["", "0", "-5", "abc"]) {
      expect(validateTransfer({ ...ok, amount }).ok).toBe(false);
    }
  });
  it("rejects more than the balance, naming the balance", () => {
    expect(validateTransfer({ ...ok, amount: "10.01" })).toEqual({
      ok: false,
      error: "That's more than the $10.00 in this account.",
    });
  });
  it("explains an empty or overdrawn account", () => {
    for (const balanceCents of [0, -250]) {
      expect(validateTransfer({ ...ok, balanceCents })).toEqual({
        ok: false,
        error: "This account has no money to move.",
      });
    }
  });
  it("requires a date", () => {
    expect(validateTransfer({ ...ok, date: "" })).toEqual({ ok: false, error: "Pick a date." });
  });
});

describe("matchesSearch", () => {
  const candy = { amount_cents: -525, note: "Candy" };
  const transfer = {
    amount_cents: -1000,
    note: null,
    transfer_id: "t-1",
    transfer_account_name: "Savings",
  };
  const voided = { amount_cents: 2000, note: "Allowance", void_reason: "Entered twice" };

  it("matches everything for a blank search", () => {
    expect(matchesSearch(candy, "  ")).toBe(true);
  });
  it("matches the note, ignoring case", () => {
    expect(matchesSearch(candy, "CANDY")).toBe(true);
    expect(matchesSearch(candy, "gum")).toBe(false);
  });
  it("matches a transfer by its label", () => {
    expect(matchesSearch(transfer, "transfer to sav")).toBe(true);
    expect(matchesSearch({ ...transfer, note: "Bike fund" }, "savings")).toBe(true);
  });
  it("matches a void's reason", () => {
    expect(matchesSearch(voided, "twice")).toBe(true);
    expect(matchesSearch({ ...voided, void_reason: null }, "twice")).toBe(false);
  });
  it("matches the amount with or without a dollar sign", () => {
    expect(matchesSearch(candy, "5.25")).toBe(true);
    expect(matchesSearch(candy, "$5.25")).toBe(true);
    expect(matchesSearch(candy, "-$5")).toBe(true);
    expect(matchesSearch(candy, "6.00")).toBe(false);
  });
});
