import { useEffect, useRef, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import type { Database } from "../lib/database.types";
import { centsToInputValue } from "../lib/money";
import { isoToDateInput } from "../lib/format";
import {
  buildTransactionPatch,
  directionOf,
  transferLabel,
  validateVoidReason,
  VOID_REASON_MAX,
  type Direction,
  type EditableTransaction,
} from "../lib/transactions";
import { TextField } from "./form";
import { DirectionToggle } from "./DirectionToggle";
import { Alert, Modal, Spinner } from "./ui";

export interface EditableEntry extends EditableTransaction {
  id: string;
  /** Set on either side of a transfer (#23). */
  transfer_id?: string | null;
  /** The other side's account name; null if that account was deleted. */
  transfer_account_name?: string | null;
}

type TransactionUpdate = Database["public"]["Tables"]["transactions"]["Update"];

const GONE_MESSAGE = "This entry no longer exists. It may have been removed on another device.";

/**
 * Edit or void one ledger entry (parents only; RLS enforces that too).
 * Voiding keeps the entry in the history, crossed out, and stops it counting
 * toward the balance. The database stamps who voided it and when, and freezes
 * it afterward.
 * Render it only while an entry is selected, keyed by the entry's id, so the
 * form starts from that entry's stored values each time it opens.
 */
export function EditTransactionModal({
  entry,
  onClose,
  onSaved,
}: {
  entry: EditableEntry;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [direction, setDirection] = useState<Direction>(directionOf(entry.amount_cents));
  const [amount, setAmount] = useState(centsToInputValue(entry.amount_cents));
  const [date, setDate] = useState(isoToDateInput(entry.occurred_at));
  const [note, setNote] = useState(entry.note ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [voidReason, setVoidReason] = useState("");
  const voidButton = useRef<HTMLButtonElement>(null);
  const returnFocusToVoid = useRef(false);

  // Cancel removes the button that had focus; hand focus back to "Void"
  // instead of letting it fall to the page behind the dialog.
  useEffect(() => {
    if (!confirmVoid && returnFocusToVoid.current) {
      returnFocusToVoid.current = false;
      voidButton.current?.focus();
    }
  }, [confirmVoid]);

  // A transfer's two sides stay in step in the database: editing this side
  // updates the other one, and voiding it voids both. Its direction is fixed,
  // so the in/out toggle is hidden.
  const transfer = transferLabel(entry);
  const otherSide = entry.transfer_account_name ?? null;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const result = buildTransactionPatch(entry, { direction, amount, date, note });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    if (Object.keys(result.patch).length === 0) {
      onClose();
      return;
    }
    await save(result.patch);
  }

  async function onVoidSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const result = validateVoidReason(voidReason);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    // The database replaces this time with its own clock.
    await save({ voided_at: new Date().toISOString(), void_reason: result.reason });
  }

  function openVoid() {
    setError(null);
    setConfirmVoid(true);
  }

  function cancelVoid() {
    setError(null);
    returnFocusToVoid.current = true;
    setConfirmVoid(false);
  }

  async function save(patch: TransactionUpdate) {
    setBusy(true);
    // .select() returns the updated rows, so a row that vanished (or that RLS
    // hides) shows up as an empty result instead of a silent no-op. A row
    // voided on another device comes back as the database's error.
    const { data, error } = await supabase
      .from("transactions")
      .update(patch)
      .eq("id", entry.id)
      .select("id");
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    if (!data || data.length === 0) {
      setError(GONE_MESSAGE);
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal open onClose={onClose} title={transfer ? "Edit transfer" : "Edit entry"}>
      <div className="space-y-5">
        <form onSubmit={onSubmit} className="space-y-3">
          {/* While voiding, errors show next to the reason instead. */}
          {error && !confirmVoid && <Alert>{error}</Alert>}
          {transfer ? (
            <Alert kind="info">
              {transfer}.{" "}
              {otherSide
                ? `Changes to the amount, date, or note also update the ${otherSide} side.`
                : "The other account was deleted, so only this side changes."}
            </Alert>
          ) : (
            <DirectionToggle value={direction} onChange={setDirection} />
          )}
          <div className="grid grid-cols-2 gap-2">
            <TextField
              label="Amount"
              inputMode="decimal"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              required
            />
            <TextField
              label="Date"
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              required
            />
          </div>
          <TextField
            label="Note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            maxLength={280}
            placeholder="e.g. Allowance, Chores, Spent at store"
          />
          <button className="btn btn-primary w-full" disabled={busy}>
            {busy ? <Spinner /> : "Save changes"}
          </button>
        </form>

        <div className="border-t border-slate-200 pt-4">
          {!confirmVoid ? (
            <button
              ref={voidButton}
              type="button"
              className="btn btn-danger w-full"
              onClick={openVoid}
            >
              {transfer ? "Void transfer" : "Void entry"}
            </button>
          ) : (
            // noValidate: the reason is checked by validateVoidReason, which
            // shows its message in an Alert rather than a browser bubble.
            <form onSubmit={onVoidSubmit} noValidate className="space-y-3">
              <p className="text-sm text-slate-600">
                {transfer && otherSide
                  ? `Void this transfer? Both sides (here and in ${otherSide}) stay in the history, crossed out, and stop counting toward the balances. This can't be undone.`
                  : "Void this entry? It stays in the history, crossed out, and stops counting toward the balance. This can't be undone."}
              </p>
              {error && <Alert>{error}</Alert>}
              <TextField
                label="Reason"
                hint="Shown with the crossed-out entry, to parents and kids."
                value={voidReason}
                onChange={(e) => setVoidReason(e.target.value)}
                maxLength={VOID_REASON_MAX}
                placeholder="e.g. Entered twice"
                required
                // The "Void" button that had focus is gone; move focus to the
                // field the parent needs next, so it isn't lost.
                autoFocus
              />
              <div className="flex gap-2">
                <button type="button" className="btn btn-secondary flex-1" onClick={cancelVoid}>
                  Cancel
                </button>
                <button type="submit" className="btn btn-danger flex-1" disabled={busy}>
                  {busy ? <Spinner /> : "Yes, void"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </Modal>
  );
}
