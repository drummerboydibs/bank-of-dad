import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faArrowLeft, faPen, faRightLeft } from "@fortawesome/free-solid-svg-icons";
import { supabase } from "../lib/supabase";
import { useAuth } from "../context/AuthContext";
import { SelectField, TextField } from "../components/form";
import { AccountGlyph, ColorPicker } from "../components/appearance";
import { DirectionToggle } from "../components/DirectionToggle";
import { EditTransactionModal, type EditableEntry } from "../components/EditTransactionModal";
import { TransferModal } from "../components/TransferModal";
import { Alert, EmptyState, Modal, Money, Spinner } from "../components/ui";
import {
  ACCOUNT_TYPE_OPTIONS,
  BRAND_OPTIONS,
  DEFAULT_ACCOUNT_TYPE,
  DEFAULT_COLOR_KEY,
  cardTint,
} from "../lib/appearance";
import { formatCents, parseDollarsToCents } from "../lib/money";
import { dateInputToIso, formatDate, todayInputValue } from "../lib/format";
import {
  editedLabel,
  entryTitle,
  toSignedCents,
  transferLabel,
  type Direction,
} from "../lib/transactions";

interface AccountInfo {
  name: string;
  kid_user_id: string;
  balance_cents: number;
  color: string | null;
  account_type: string | null;
  brand: string | null;
}
interface LedgerRow {
  id: string;
  amount_cents: number;
  note: string | null;
  occurred_at: string;
  created_by_name: string | null;
  running_balance_cents: number;
  edited_at: string | null;
  edited_by_name: string | null;
  transfer_id: string | null;
  transfer_account_name: string | null;
}

export default function AccountLedger() {
  const { accountId = "" } = useParams();
  const { role } = useAuth();
  const isParent = role === "parent";
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showEdit, setShowEdit] = useState(false);
  const [editing, setEditing] = useState<EditableEntry | null>(null);
  const [showTransfer, setShowTransfer] = useState(false);

  async function load() {
    setLoading(true);
    const [{ data: acc }, { data: tx }] = await Promise.all([
      supabase
        .from("account_balances")
        .select("name, kid_user_id, balance_cents, color, account_type, brand")
        .eq("account_id", accountId)
        .maybeSingle(),
      supabase
        .from("transactions_with_balance")
        .select(
          "id, amount_cents, note, occurred_at, created_by_name, running_balance_cents, edited_at, edited_by_name, transfer_id, transfer_account_name",
        )
        .eq("account_id", accountId)
        .order("occurred_at", { ascending: false })
        .order("created_at", { ascending: false }),
    ]);
    setAccount((acc as AccountInfo) ?? null);
    setRows((tx ?? []) as LedgerRow[]);
    setLoading(false);
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  if (loading)
    return (
      <div className="flex justify-center py-10 text-green-700">
        <Spinner className="h-7 w-7" />
      </div>
    );
  if (!account)
    return (
      <EmptyState title="Account not found">
        <Link to="/app" className="text-green-700">
          Back to home
        </Link>
      </EmptyState>
    );

  return (
    <div className="space-y-4">
      <Link to="/app" className="flex items-center gap-1.5 text-sm text-slate-500">
        <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
        Home
      </Link>

      <div className={`rounded-2xl border p-4 text-center shadow-sm ${cardTint(account.color)}`}>
        <div className="mb-1 flex items-center justify-center gap-2">
          <AccountGlyph
            accountType={account.account_type}
            brand={account.brand}
            color={account.color}
          />
          <p className="text-sm font-medium text-slate-600">{account.name}</p>
        </div>
        <Money cents={account.balance_cents} className="text-3xl font-bold" />
        {isParent && (
          <button
            type="button"
            className="mt-2 block w-full text-xs text-slate-500 underline-offset-2 hover:underline"
            onClick={() => setShowEdit(true)}
          >
            Edit account
          </button>
        )}
      </div>

      {isParent && (
        <button
          type="button"
          className="btn btn-secondary w-full"
          aria-haspopup="dialog"
          onClick={() => setShowTransfer(true)}
        >
          <FontAwesomeIcon icon={faRightLeft} aria-hidden="true" />
          Transfer to another account
        </button>
      )}

      {isParent && <AddMoneyForm accountId={accountId} onAdded={load} />}

      {isParent && showTransfer && (
        <TransferModal
          from={{
            account_id: accountId,
            name: account.name,
            balance_cents: account.balance_cents,
            kid_user_id: account.kid_user_id,
          }}
          onClose={() => setShowTransfer(false)}
          onTransferred={load}
        />
      )}

      {isParent && (
        <EditAccountModal
          open={showEdit}
          onClose={() => setShowEdit(false)}
          accountId={accountId}
          initial={account}
          onSaved={load}
        />
      )}

      {isParent && editing && (
        <EditTransactionModal
          key={editing.id}
          entry={editing}
          onClose={() => setEditing(null)}
          onSaved={load}
        />
      )}

      <h2 className="font-semibold">History</h2>
      {isParent && rows.length > 0 && (
        <p className="-mt-2 text-xs text-slate-500">Tap an entry to edit or delete it.</p>
      )}
      {rows.length === 0 ? (
        <EmptyState title="No transactions yet">
          {isParent ? "Add money above to get started." : "Nothing here yet."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {rows.map((r) => (
            <li key={r.id}>
              {isParent ? (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  className="w-full px-4 py-3 text-left hover:bg-slate-50 focus-visible:bg-slate-50"
                  onClick={() =>
                    setEditing({
                      id: r.id,
                      amount_cents: r.amount_cents,
                      note: r.note,
                      occurred_at: r.occurred_at,
                      transfer_id: r.transfer_id,
                      transfer_account_name: r.transfer_account_name,
                    })
                  }
                >
                  <LedgerRowContent row={r} editable />
                </button>
              ) : (
                <div className="px-4 py-3">
                  <LedgerRowContent row={r} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function LedgerRowContent({ row, editable = false }: { row: LedgerRow; editable?: boolean }) {
  const edited = editedLabel(row);
  const transfer = transferLabel(row);
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <p className="flex items-center gap-1.5 truncate text-sm font-medium">
          {transfer && (
            <FontAwesomeIcon
              icon={faRightLeft}
              className="shrink-0 text-xs text-slate-400"
              aria-hidden="true"
            />
          )}
          <span className="truncate">{entryTitle(row)}</span>
        </p>
        <p className="text-xs text-slate-500">
          {/* With a custom note the title no longer says "Transfer…", so keep it here. */}
          {transfer && row.note ? `${transfer} · ` : ""}
          {formatDate(row.occurred_at)}
          {row.created_by_name ? ` · by ${row.created_by_name}` : ""}
          {edited ? ` · ${edited}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <div className="text-right">
          <Money cents={row.amount_cents} signed className="font-semibold" />
          <p className="text-xs text-slate-500">bal {formatCents(row.running_balance_cents)}</p>
        </div>
        {editable && (
          <>
            <FontAwesomeIcon icon={faPen} className="text-xs text-slate-400" aria-hidden="true" />
            <span className="sr-only">Edit entry</span>
          </>
        )}
      </div>
    </div>
  );
}

function AddMoneyForm({ accountId, onAdded }: { accountId: string; onAdded: () => void }) {
  const [direction, setDirection] = useState<Direction>("in");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [date, setDate] = useState(todayInputValue());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseDollarsToCents(amount);
    if (cents === null || cents === 0) {
      setError("Enter an amount greater than $0.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.from("transactions").insert({
      account_id: accountId,
      amount_cents: toSignedCents(direction, cents),
      note: note.trim() || null,
      occurred_at: dateInputToIso(date),
    });
    setBusy(false);
    if (error) {
      setError(error.message);
      return;
    }
    setAmount("");
    setNote("");
    setDirection("in");
    setDate(todayInputValue());
    onAdded();
  }

  return (
    <form onSubmit={onSubmit} className="card space-y-3">
      {error && <Alert>{error}</Alert>}
      <DirectionToggle value={direction} onChange={setDirection} />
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
        {busy ? <Spinner /> : direction === "in" ? "Add money" : "Subtract money"}
      </button>
    </form>
  );
}

function EditAccountModal({
  open,
  onClose,
  accountId,
  initial,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  accountId: string;
  initial: AccountInfo;
  onSaved: () => void;
}) {
  const [name, setName] = useState(initial.name);
  const [color, setColor] = useState(initial.color ?? DEFAULT_COLOR_KEY);
  const [accountType, setAccountType] = useState(initial.account_type ?? DEFAULT_ACCOUNT_TYPE);
  const [brand, setBrand] = useState(initial.brand ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Re-sync the form whenever the account data changes or the modal reopens.
  useEffect(() => {
    setName(initial.name);
    setColor(initial.color ?? DEFAULT_COLOR_KEY);
    setAccountType(initial.account_type ?? DEFAULT_ACCOUNT_TYPE);
    setBrand(initial.brand ?? "");
    setError(null);
  }, [initial, open]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    const { error } = await supabase
      .from("accounts")
      .update({
        name: name.trim(),
        color,
        account_type: accountType,
        brand: accountType === "gift_card" && brand ? brand : null,
      })
      .eq("id", accountId);
    setBusy(false);
    if (error) {
      setError(
        /duplicate|unique/i.test(error.message)
          ? "An account with that name already exists for this kid."
          : error.message,
      );
      return;
    }
    onSaved();
    onClose();
  }

  return (
    <Modal open={open} onClose={onClose} title="Edit account">
      <form onSubmit={onSubmit} className="space-y-4">
        {error && <Alert>{error}</Alert>}
        <TextField
          label="Account name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
        />
        <SelectField
          label="Type"
          value={accountType}
          onChange={(e) => setAccountType(e.target.value)}
        >
          {ACCOUNT_TYPE_OPTIONS.map((t) => (
            <option key={t.key} value={t.key}>
              {t.label}
            </option>
          ))}
        </SelectField>
        {accountType === "gift_card" && (
          <SelectField label="Brand" value={brand} onChange={(e) => setBrand(e.target.value)}>
            <option value="">No brand</option>
            {BRAND_OPTIONS.map((b) => (
              <option key={b.key} value={b.key}>
                {b.label}
              </option>
            ))}
          </SelectField>
        )}
        <ColorPicker value={color} onChange={setColor} />
        <button className="btn btn-primary w-full" disabled={busy}>
          {busy ? <Spinner /> : "Save changes"}
        </button>
      </form>
    </Modal>
  );
}
