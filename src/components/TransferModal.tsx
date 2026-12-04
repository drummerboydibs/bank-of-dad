import { useEffect, useState, type FormEvent } from "react";
import { supabase } from "../lib/supabase";
import { formatCents } from "../lib/money";
import { dateInputToIso, todayInputValue } from "../lib/format";
import { validateTransfer } from "../lib/transactions";
import { SelectField, TextField } from "./form";
import { Alert, Modal, Money, Spinner } from "./ui";

/** The account money moves out of. */
export interface TransferSource {
  account_id: string;
  name: string;
  balance_cents: number;
  kid_user_id: string;
}

interface Target {
  account_id: string;
  name: string;
}

/**
 * Move money from one of a kid's accounts to another (parents only).
 * Both sides are written by the transfer_funds RPC in one database
 * transaction, which also refuses to move more than the balance.
 */
export function TransferModal({
  from,
  onClose,
  onTransferred,
}: {
  from: TransferSource;
  onClose: () => void;
  onTransferred: () => void;
}) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [toId, setToId] = useState("");
  const [amount, setAmount] = useState("");
  const [date, setDate] = useState(todayInputValue());
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // The kid's other accounts are the only valid destinations.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("account_balances")
        .select("account_id, name")
        .eq("kid_user_id", from.kid_user_id)
        .neq("account_id", from.account_id)
        .order("name");
      if (cancelled) return;
      if (error) setError(error.message);
      const list = (data ?? []) as Target[];
      setTargets(list);
      if (list.length === 1) setToId(list[0].account_id);
    })();
    return () => {
      cancelled = true;
    };
  }, [from.account_id, from.kid_user_id]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const check = validateTransfer({
      toAccountId: toId,
      amount,
      date,
      balanceCents: from.balance_cents,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }
    setBusy(true);
    const { error } = await supabase.rpc("transfer_funds", {
      p_from_account: from.account_id,
      p_to_account: toId,
      p_amount_cents: check.cents,
      p_note: note.trim() || undefined,
      p_occurred_at: dateInputToIso(date),
    });
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    onTransferred();
    onClose();
  }

  return (
    <Modal open onClose={onClose} title="Transfer money">
      <div className="space-y-4">
        <p className="text-sm text-slate-600">
          From <span className="font-medium text-slate-900">{from.name}</span> ·{" "}
          <Money cents={from.balance_cents} className="font-medium" /> available
        </p>

        {targets === null ? (
          <div className="flex justify-center py-4 text-green-700">
            <Spinner />
          </div>
        ) : targets.length === 0 ? (
          <>
            {error && <Alert>{error}</Alert>}
            {!error && (
              <Alert kind="info">
                {from.name} is this kid's only account. Add another account to move money between
                them.
              </Alert>
            )}
          </>
        ) : (
          <form onSubmit={onSubmit} className="space-y-3">
            {error && <Alert>{error}</Alert>}
            <SelectField label="To" value={toId} onChange={(e) => setToId(e.target.value)}>
              <option value="">Choose an account</option>
              {targets.map((t) => (
                <option key={t.account_id} value={t.account_id}>
                  {t.name}
                </option>
              ))}
            </SelectField>
            <div className="grid grid-cols-2 gap-2">
              <TextField
                label="Amount"
                inputMode="decimal"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                hint={`Up to ${formatCents(Math.max(from.balance_cents, 0))}`}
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
              placeholder="Optional, e.g. Saving for a bike"
            />
            <button className="btn btn-primary w-full" disabled={busy}>
              {busy ? <Spinner /> : "Transfer"}
            </button>
          </form>
        )}
      </div>
    </Modal>
  );
}
