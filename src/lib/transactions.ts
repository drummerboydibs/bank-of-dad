import { formatCents, parseDollarsToCents } from "./money";
import { dateInputToIso, isoToDateInput } from "./format";

/** Money in (+) or money out (−). Amounts are stored signed. */
export type Direction = "in" | "out";

/** The editable fields of a ledger entry, as stored. */
export interface EditableTransaction {
  amount_cents: number;
  note: string | null;
  occurred_at: string;
}

/** What the edit form holds: the raw strings a parent typed. */
export interface TransactionFormValues {
  direction: Direction;
  amount: string;
  date: string;
  note: string;
}

export type TransactionPatch = Partial<EditableTransaction>;

export type PatchResult = { ok: true; patch: TransactionPatch } | { ok: false; error: string };

/** Apply a direction to an unsigned amount: in -> positive, out -> negative. */
export function toSignedCents(direction: Direction, cents: number): number {
  return direction === "in" ? Math.abs(cents) : -Math.abs(cents);
}

/** The direction of a stored, signed amount. */
export function directionOf(cents: number): Direction {
  return cents < 0 ? "out" : "in";
}

/**
 * Compare the edit form against the stored entry and return only the fields
 * that changed. Unchanged fields are left out on purpose: re-sending the same
 * date would re-anchor it to local noon (which moves it if the entry was made
 * in another time zone) and would mark the entry "edited" for no reason.
 */
export function buildTransactionPatch(
  original: EditableTransaction,
  form: TransactionFormValues,
): PatchResult {
  const cents = parseDollarsToCents(form.amount);
  if (cents === null || cents === 0) {
    return { ok: false, error: "Enter an amount greater than $0." };
  }
  if (!form.date) {
    return { ok: false, error: "Pick a date." };
  }

  const patch: TransactionPatch = {};
  const amount = toSignedCents(form.direction, cents);
  if (amount !== original.amount_cents) patch.amount_cents = amount;

  const note = form.note.trim() || null;
  if (note !== (original.note ?? null)) patch.note = note;

  if (form.date !== isoToDateInput(original.occurred_at)) {
    patch.occurred_at = dateInputToIso(form.date);
  }

  return { ok: true, patch };
}

/**
 * The "edited" marker shown in history, e.g. "edited by Mom". Null when the
 * entry was never edited. Falls back to plain "edited" when the editor's name
 * wasn't recorded.
 */
export function editedLabel(row: {
  edited_at?: string | null;
  edited_by_name?: string | null;
}): string | null {
  if (!row.edited_at) return null;
  return row.edited_by_name ? `edited by ${row.edited_by_name}` : "edited";
}

/**
 * The "voided" marker shown in history, e.g. "voided by Mom". Null for an
 * entry that still counts. Falls back to plain "voided" when the name wasn't
 * recorded.
 */
export function voidedLabel(row: {
  voided_at?: string | null;
  voided_by_name?: string | null;
}): string | null {
  if (!row.voided_at) return null;
  return row.voided_by_name ? `voided by ${row.voided_by_name}` : "voided";
}

/**
 * Money in, money out, and the net for a list of entries, as Reports shows
 * them. Voided entries are left out, matching the balances the database
 * computes. A transfer with both sides in the list only moved money between
 * two of the listed accounts, so it isn't counted as money in or out (its
 * sides cancel in the net either way). With one side in the list, money did
 * leave or reach the listed accounts, so that side counts.
 */
export function sumEntries(
  rows: { amount_cents: number; voided_at?: string | null; transfer_id?: string | null }[],
): { inc: number; out: number; net: number } {
  const counted = rows.filter((r) => !r.voided_at);
  const sidesListed = new Map<string, number>();
  for (const r of counted) {
    if (r.transfer_id) sidesListed.set(r.transfer_id, (sidesListed.get(r.transfer_id) ?? 0) + 1);
  }

  let inc = 0;
  let out = 0;
  for (const r of counted) {
    if (r.transfer_id && sidesListed.get(r.transfer_id) === 2) continue;
    if (r.amount_cents >= 0) inc += r.amount_cents;
    else out += r.amount_cents;
  }
  return { inc, out, net: inc + out };
}

/** Longest void reason the database accepts. */
export const VOID_REASON_MAX = 280;

export type VoidReasonCheck = { ok: true; reason: string } | { ok: false; error: string };

/**
 * Check the reason a parent gives for voiding an entry. The database applies
 * the same rule (trg_guard_voids); this gives the message before the request.
 */
export function validateVoidReason(input: string): VoidReasonCheck {
  const reason = input.trim();
  if (!reason) return { ok: false, error: "Give a reason for voiding this entry." };
  if (reason.length > VOID_REASON_MAX) {
    return { ok: false, error: `Keep the reason to ${VOID_REASON_MAX} characters or fewer.` };
  }
  return { ok: true, reason };
}

/** The fields needed to describe a history row. */
export interface DescribableRow {
  amount_cents: number;
  note: string | null;
  transfer_id?: string | null;
  transfer_account_name?: string | null;
}

/**
 * "Transfer to Savings" or "Transfer from Spending" for one side of a
 * transfer; null for an ordinary entry. If the other account was deleted, its
 * name is gone, so say that instead.
 */
export function transferLabel(row: DescribableRow): string | null {
  if (!row.transfer_id) return null;
  const other = row.transfer_account_name ?? "a deleted account";
  return row.amount_cents < 0 ? `Transfer to ${other}` : `Transfer from ${other}`;
}

/** The headline for a history row: its note, or else what kind of entry it is. */
export function entryTitle(row: DescribableRow): string {
  return row.note || transferLabel(row) || (row.amount_cents >= 0 ? "Deposit" : "Withdrawal");
}

export type TransferCheck = { ok: true; cents: number } | { ok: false; error: string };

/**
 * Check a transfer form before calling transfer_funds. The database enforces
 * the same rules; this only gives the parent a faster, clearer message.
 */
export function validateTransfer(input: {
  toAccountId: string;
  amount: string;
  date: string;
  balanceCents: number;
}): TransferCheck {
  if (!input.toAccountId) {
    return { ok: false, error: "Pick an account to move the money to." };
  }
  const cents = parseDollarsToCents(input.amount);
  if (cents === null || cents === 0) {
    return { ok: false, error: "Enter an amount greater than $0." };
  }
  if (cents > input.balanceCents) {
    return {
      ok: false,
      error:
        input.balanceCents > 0
          ? `That's more than the ${formatCents(input.balanceCents)} in this account.`
          : "This account has no money to move.",
    };
  }
  if (!input.date) {
    return { ok: false, error: "Pick a date." };
  }
  return { ok: true, cents };
}

/**
 * Does a history row match a Reports search? Matches the title as shown (so
 * "transfer" finds transfers without a note), the transfer label, a void's
 * reason, and the amount typed with or without "$".
 */
export function matchesSearch(
  row: DescribableRow & { void_reason?: string | null },
  search: string,
): boolean {
  const term = search.trim().toLowerCase();
  if (!term) return true;
  const text = [entryTitle(row), transferLabel(row), row.void_reason]
    .filter(Boolean)
    .join("\n")
    .toLowerCase();
  return (
    text.includes(term) ||
    formatCents(row.amount_cents).toLowerCase().includes(term) ||
    (Math.abs(row.amount_cents) / 100).toFixed(2).includes(term)
  );
}
