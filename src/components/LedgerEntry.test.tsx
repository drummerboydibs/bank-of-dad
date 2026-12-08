import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { dateInputToIso } from "../lib/format";
import { LedgerEntry, type LedgerEntryRow } from "./LedgerEntry";

const deposit: LedgerEntryRow = {
  id: "tx-1",
  amount_cents: 500,
  note: "Allowance",
  occurred_at: dateInputToIso("2026-11-01"),
  created_by_name: "Dad",
  running_balance_cents: 1500,
  edited_at: null,
  edited_by_name: null,
  voided_at: null,
  voided_by_name: null,
  void_reason: null,
};

const voided: LedgerEntryRow = {
  ...deposit,
  voided_at: "2026-11-02T12:00:00Z",
  voided_by_name: "Mom",
  void_reason: "Entered twice",
};

describe("LedgerEntry", () => {
  it("shows the title, details, amount, and running balance", () => {
    render(<LedgerEntry row={deposit} />);
    expect(screen.getByText("Allowance")).not.toHaveClass("line-through");
    expect(screen.getByText("Nov 1, 2026 · by Dad")).toBeInTheDocument();
    expect(screen.getByText("+$5.00")).not.toHaveClass("line-through");
    expect(screen.getByText("bal $15.00")).toBeInTheDocument();
  });

  it("crosses out a voided entry and says who voided it in text", () => {
    render(<LedgerEntry row={voided} />);
    expect(screen.getByText("Allowance")).toHaveClass("line-through");
    // Gray, not a faded green: keeps the text above WCAG AA contrast.
    expect(screen.getByText("+$5.00")).toHaveClass("line-through", "text-slate-500");
    expect(screen.getByText("+$5.00")).not.toHaveClass("text-green-800");
    // Screen readers don't announce strikethrough, so the words carry it.
    expect(screen.getByText("Nov 1, 2026 · by Dad · voided by Mom")).toBeInTheDocument();
  });

  it("shows why the entry was voided, not crossed out", () => {
    render(<LedgerEntry row={voided} />);
    const reason = screen.getByText("Reason: Entered twice");
    expect(reason).not.toHaveClass("line-through");
  });

  it("shows no reason line on an entry that counts", () => {
    // A stray reason on a row that isn't voided can't happen in the database,
    // but the row still shouldn't claim a void.
    render(<LedgerEntry row={{ ...deposit, void_reason: "stray" }} />);
    expect(screen.queryByText(/^Reason:/)).not.toBeInTheDocument();
  });

  it("shows a negative running balance in red", () => {
    render(<LedgerEntry row={{ ...deposit, running_balance_cents: -250 }} />);
    expect(screen.getByText("bal -$2.50")).toHaveClass("text-red-700");
  });

  it("keeps a zero or positive running balance gray", () => {
    const { rerender } = render(<LedgerEntry row={{ ...deposit, running_balance_cents: 0 }} />);
    expect(screen.getByText("bal $0.00")).toHaveClass("text-slate-500");
    rerender(<LedgerEntry row={deposit} />);
    expect(screen.getByText("bal $15.00")).toHaveClass("text-slate-500");
  });

  it("hides the running balance on a voided entry", () => {
    render(<LedgerEntry row={voided} />);
    expect(screen.queryByText(/^bal /)).not.toBeInTheDocument();
  });

  it("lists both the edit and the void when an edited entry is voided", () => {
    render(
      <LedgerEntry row={{ ...voided, edited_at: "2026-11-01T18:00:00Z", edited_by_name: "Dad" }} />,
    );
    expect(screen.getByText(/edited by Dad · voided by Mom$/)).toBeInTheDocument();
  });

  it("names the account when given one", () => {
    render(<LedgerEntry row={deposit} accountName="Savings" />);
    expect(screen.getByText("Nov 1, 2026 · Savings · by Dad")).toBeInTheDocument();
  });

  it("marks an editable row with screen-reader text", () => {
    const { rerender } = render(<LedgerEntry row={deposit} />);
    expect(screen.queryByText("Edit entry")).not.toBeInTheDocument();
    rerender(<LedgerEntry row={deposit} editable />);
    expect(screen.getByText("Edit entry")).toHaveClass("sr-only");
  });

  it("keeps the transfer label in the details when the note replaces it", () => {
    render(
      <LedgerEntry
        row={{
          ...deposit,
          note: "Bike fund",
          transfer_id: "t-1",
          transfer_account_name: "Spending",
        }}
      />,
    );
    expect(screen.getByText("Bike fund")).toBeInTheDocument();
    expect(screen.getByText(/^Transfer from Spending · Nov 1, 2026/)).toBeInTheDocument();
  });
});
