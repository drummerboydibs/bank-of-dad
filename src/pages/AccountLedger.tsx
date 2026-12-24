import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faArrowLeft, faRightLeft } from "@fortawesome/free-solid-svg-icons";
import { supabase } from "../lib/supabase";
import { useAuth } from "../context/AuthContext";
import { SelectField, TextField } from "../components/form";
import { AccountGlyph, Avatar, ColorPicker } from "../components/appearance";
import { DirectionToggle } from "../components/DirectionToggle";
import { EditTransactionModal, type EditableEntry } from "../components/EditTransactionModal";
import { TransferModal } from "../components/TransferModal";
import { LedgerEntry, type LedgerEntryRow } from "../components/LedgerEntry";
import { Alert, EmptyState, Modal, Money, Spinner } from "../components/ui";
import {
  ACCOUNT_TYPE_OPTIONS,
  BRAND_OPTIONS,
  DEFAULT_ACCOUNT_TYPE,
  DEFAULT_COLOR_KEY,
  cardTint,
} from "../lib/appearance";
import { parseDollarsToCents } from "../lib/money";
import { dateInputToIso, todayInputValue } from "../lib/format";
import { toSignedCents, type Direction } from "../lib/transactions";

interface AccountInfo {
  name: string;
  kid_user_id: string;
  balance_cents: number;
  color: string | null;
  account_type: string | null;
  brand: string | null;
}
/** The kid an account belongs to, shown to parents at the top of the page. */
interface KidInfo {
  user_id: string;
  display_name: string;
  color: string | null;
  avatar: string | null;
}
type LedgerRow = LedgerEntryRow;

export default function AccountLedger() {
  const { accountId = "" } = useParams();
  const { role } = useAuth();
  const isParent = role === "parent";
  const [account, setAccount] = useState<AccountInfo | null>(null);
  const [kid, setKid] = useState<KidInfo | null>(null);
  const [rows, setRows] = useState<LedgerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [showEdit, setShowEdit] = useState(false);
  const [editing, setEditing] = useState<EditableEntry | null>(null);
  const [showTransfer, setShowTransfer] = useState(false);

  // After an entry is edited or voided, focus moves to its row once the list
  // reloads (see the effect below).
  const focusAfterLoad = useRef<string | null>(null);

  // Refreshes in place. Only the first load replaces the page with a
  // spinner: swapping it out after a save would unmount the element that had
  // focus, dropping keyboard and screen-reader users at the top of the page.
  async function load() {
    const [{ data: acc }, { data: tx }] = await Promise.all([
      supabase
        .from("account_balances")
        .select("name, kid_user_id, balance_cents, color, account_type, brand")
        .eq("account_id", accountId)
        .maybeSingle(),
      supabase
        .from("transactions_with_balance")
        .select(
          "id, amount_cents, note, occurred_at, created_by_name, running_balance_cents, edited_at, edited_by_name, transfer_id, transfer_account_name, voided_at, voided_by_name, void_reason",
        )
        .eq("account_id", accountId)
        .order("occurred_at", { ascending: false })
        .order("created_at", { ascending: false }),
    ]);
    const info = (acc as AccountInfo) ?? null;
    // Parents see whose account this is. An account never changes kids, so
    // this is fetched once per account, before the first render, rather than
    // popping in and shifting the page.
    if (isParent && info && kid?.user_id !== info.kid_user_id) {
      const { data: member } = await supabase
        .from("household_members")
        .select("user_id, display_name, color, avatar")
        .eq("user_id", info.kid_user_id)
        .maybeSingle();
      setKid((member as KidInfo) ?? null);
    }
    setAccount(info);
    setRows((tx ?? []) as LedgerRow[]);
    setLoading(false);
  }

  useEffect(() => {
    setLoading(true);
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accountId]);

  // A voided row stops being a button, so the dialog can't hand focus back to
  // it. Focus the row itself, which now reads "voided by …" and the reason.
  useEffect(() => {
    const id = focusAfterLoad.current;
    if (!id) return;
    focusAfterLoad.current = null;
    document.getElementById(entryElementId(id))?.focus();
  }, [rows]);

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
      {kid ? (
        // Parents: name the kid at the top, and go back to the kid's page,
        // where their other accounts are, instead of Home.
        <>
          <Link
            to={`/app/kid/${kid.user_id}`}
            className="flex items-center gap-1.5 text-sm text-slate-500"
          >
            <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
            <Avatar name={kid.display_name} color={kid.color} avatar={kid.avatar} size="xs" />
            {kid.display_name}'s accounts
          </Link>
          <div className="flex items-center gap-3">
            <Avatar name={kid.display_name} color={kid.color} avatar={kid.avatar} />
            <h1 className="min-w-0 truncate text-xl font-bold">{kid.display_name}</h1>
          </div>
        </>
      ) : (
        <Link to="/app" className="flex items-center gap-1.5 text-sm text-slate-500">
          <FontAwesomeIcon icon={faArrowLeft} aria-hidden="true" />
          Home
        </Link>
      )}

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
          onSaved={() => {
            focusAfterLoad.current = editing.id;
            load();
          }}
        />
      )}

      <h2 className="font-semibold">History</h2>
      {isParent && rows.length > 0 && (
        <p className="-mt-2 text-xs text-slate-500">Tap an entry to edit or void it.</p>
      )}
      {rows.length === 0 ? (
        <EmptyState title="No transactions yet">
          {isParent ? "Add money above to get started." : "Nothing here yet."}
        </EmptyState>
      ) : (
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
          {rows.map((r) => (
            <li key={r.id}>
              {/* Voided entries are final, so only live ones open the editor. */}
              {isParent && !r.voided_at ? (
                <button
                  type="button"
                  id={entryElementId(r.id)}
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
                  <LedgerEntry row={r} editable />
                </button>
              ) : (
                // tabIndex -1: focusable by the page after a void, but not a Tab stop.
                <div
                  id={entryElementId(r.id)}
                  tabIndex={-1}
                  className="px-4 py-3 focus-visible:bg-slate-50"
                >
                  <LedgerEntry row={r} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function entryElementId(transactionId: string) {
  return `entry-${transactionId}`;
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
