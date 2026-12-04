import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import { faPen, faRightLeft } from "@fortawesome/free-solid-svg-icons";
import { formatCents } from "../lib/money";
import { formatDate } from "../lib/format";
import {
  editedLabel,
  entryTitle,
  transferLabel,
  voidedLabel,
  type DescribableRow,
} from "../lib/transactions";
import { Money } from "./ui";

/** One row of history, as read from transactions_with_balance. */
export interface LedgerEntryRow extends DescribableRow {
  id: string;
  occurred_at: string;
  created_by_name: string | null;
  running_balance_cents: number;
  edited_at: string | null;
  edited_by_name: string | null;
  voided_at: string | null;
  voided_by_name: string | null;
  void_reason: string | null;
}

/**
 * The content of one history row, shared by an account's page and Reports.
 * A voided entry is crossed out and labeled "voided by …" in text, since a
 * line-through alone isn't announced by screen readers, with the parent's
 * reason on its own line (not crossed out: it's current information). Its
 * running balance is hidden: the entry adds nothing, so the number would only
 * repeat the row below it.
 */
export function LedgerEntry({
  row,
  accountName,
  editable = false,
}: {
  row: LedgerEntryRow;
  /** Shown in the details line, for lists that mix accounts (Reports). */
  accountName?: string;
  /** Adds the pencil icon and "Edit entry" text for a tappable row. */
  editable?: boolean;
}) {
  const transfer = transferLabel(row);
  const edited = editedLabel(row);
  const voided = voidedLabel(row);
  const details = [
    // With a custom note the title no longer says "Transfer…", so keep it here.
    transfer && row.note ? transfer : null,
    formatDate(row.occurred_at),
    accountName ?? null,
    row.created_by_name ? `by ${row.created_by_name}` : null,
    edited,
    voided,
  ].filter(Boolean);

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
          <span className={`truncate ${voided ? "text-slate-500 line-through" : ""}`}>
            {entryTitle(row)}
          </span>
        </p>
        <p className="text-xs text-slate-500">{details.join(" · ")}</p>
        {voided && row.void_reason && (
          <p className="mt-0.5 break-words text-xs text-slate-600">Reason: {row.void_reason}</p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-3">
        <div className="text-right">
          {voided ? (
            // Gray rather than a faded green or red: fading drops the text
            // below WCAG AA contrast, and it no longer counts as in or out.
            <span className="font-semibold tabular-nums text-slate-500 line-through">
              {formatCents(row.amount_cents, { signed: true })}
            </span>
          ) : (
            <>
              <Money cents={row.amount_cents} signed className="font-semibold" />
              <p
                className={`text-xs ${row.running_balance_cents < 0 ? "text-red-700" : "text-slate-500"}`}
              >
                bal {formatCents(row.running_balance_cents)}
              </p>
            </>
          )}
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
