import { useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { centsToInputValue } from "../lib/money";
import { isoToDateInput } from "../lib/format";
import {
  buildTransactionPatch,
  directionOf,
  transferLabel,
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

const GONE_MESSAGE = "This entry no longer exists. It may have been deleted on another device.";

/**
 * Edit or delete one ledger entry (parents only; RLS enforces that too).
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
  const [confirmDelete, setConfirmDelete] = useState(false);

  // A transfer's two sides stay in step in the database: editing this side
  // updates the other one, and deleting it deletes both. Its direction is
  // fixed, so the in/out toggle is hidden.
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
    setBusy(true);
    // .select() returns the updated rows, so a row that vanished (or that RLS
    // hides) shows up as an empty result instead of a silent no-op.
    const { data, error } = await supabase
      .from("transactions")
      .update(result.patch)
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

  async function remove() {
    setError(null);
    setBusy(true);
    const { data, error } = await supabase
      .from("transactions")
      .delete()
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
          {error && <Alert>{error}</Alert>}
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
          {!confirmDelete ? (
            <button
              type="button"
              className="btn btn-danger w-full"
              onClick={() => setConfirmDelete(true)}
            >
              {transfer ? "Delete transfer" : "Delete entry"}
            </button>
          ) : (
            <div className="space-y-2">
              <p className="text-sm text-slate-600">
                {transfer && otherSide
                  ? `Delete this transfer? Both sides are removed (here and in ${otherSide}), both balances update right away, and this can't be undone.`
                  : "Delete this entry? The balance updates right away, and this can't be undone."}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  className="btn btn-secondary flex-1"
                  onClick={() => setConfirmDelete(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-danger flex-1"
                  onClick={remove}
                  disabled={busy}
                >
                  {busy ? <Spinner /> : "Yes, delete"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
