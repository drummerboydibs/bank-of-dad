import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dateInputToIso } from "../lib/format";
import { EditTransactionModal, type EditableEntry } from "./EditTransactionModal";

// A stand-in for the Supabase query builder. Edits and voids are both
// update(…).eq("id", …).select("id"), which resolves to { data, error }.
// There is no delete: the app no longer erases ledger rows.
const db = vi.hoisted(() => {
  const select = vi.fn();
  const eq = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ update }));
  return { from, update, eq, select };
});
vi.mock("../lib/supabase", () => ({ supabase: { from: db.from } }));

const withdrawal: EditableEntry = {
  id: "tx-1",
  amount_cents: -525,
  note: "Candy",
  occurred_at: dateInputToIso("2026-11-01"),
};

function setup(entry: EditableEntry = withdrawal) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  render(<EditTransactionModal entry={entry} onClose={onClose} onSaved={onSaved} />);
  return { onClose, onSaved, user: userEvent.setup() };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.select.mockResolvedValue({ data: [{ id: "tx-1" }], error: null });
});

describe("EditTransactionModal", () => {
  it("opens with the entry's stored values", () => {
    setup();
    expect(screen.getByRole("dialog", { name: "Edit entry" })).toBeInTheDocument();
    expect(screen.getByLabelText("Amount")).toHaveValue("5.25");
    expect(screen.getByLabelText("Date")).toHaveValue("2026-11-01");
    expect(screen.getByLabelText("Note")).toHaveValue("Candy");
    expect(screen.getByRole("button", { name: "– Money out" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("closes without a request when nothing changed", async () => {
    const { onClose, onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    expect(db.update).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });

  it("saves only the fields that changed", async () => {
    const { onClose, onSaved, user } = setup();
    const amount = screen.getByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "7.50");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.from).toHaveBeenCalledWith("transactions");
    expect(db.update).toHaveBeenCalledWith({ amount_cents: -750 });
    expect(db.eq).toHaveBeenCalledWith("id", "tx-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("can turn a withdrawal into a deposit and move its date", async () => {
    const { onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "+ Money in" }));
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-03" } });
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.update).toHaveBeenCalledWith({
      amount_cents: 525,
      occurred_at: dateInputToIso("2026-11-03"),
    });
  });

  it("shows a validation error instead of saving a $0 amount", async () => {
    const { onClose, user } = setup();
    const amount = screen.getByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "0");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Enter an amount greater than $0.");
    expect(db.update).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("keeps the dialog open and shows the server's error", async () => {
    db.select.mockResolvedValueOnce({ data: null, error: { message: "permission denied" } });
    const { onClose, onSaved, user } = setup();
    await user.type(screen.getByLabelText("Note"), "!");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("permission denied");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("explains when the entry no longer exists", async () => {
    db.select.mockResolvedValueOnce({ data: [], error: null });
    const { onSaved, user } = setup();
    await user.type(screen.getByLabelText("Note"), "!");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("no longer exists");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("asks for a reason and confirmation before voiding", async () => {
    const { onClose, onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    expect(db.update).not.toHaveBeenCalled();
    expect(screen.getByText(/stays in the history, crossed out/)).toHaveTextContent(
      "can't be undone",
    );
    // Focus moves to the reason, since the button that had it is gone.
    const reason = screen.getByLabelText("Reason");
    expect(reason).toHaveFocus();
    expect(reason).toBeRequired();

    await user.type(reason, "  Entered twice  ");
    await user.click(screen.getByRole("button", { name: "Yes, void" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // The void flag and the trimmed reason; the database stamps who and when.
    expect(db.update).toHaveBeenCalledWith({
      voided_at: expect.any(String),
      void_reason: "Entered twice",
    });
    expect(db.eq).toHaveBeenCalledWith("id", "tx-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("won't void without a reason", async () => {
    const { onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.type(screen.getByLabelText("Reason"), "   ");
    await user.click(screen.getByRole("button", { name: "Yes, void" }));

    expect(screen.getByRole("alert")).toHaveTextContent("Give a reason for voiding this entry.");
    expect(db.update).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("voids when Enter is pressed in the reason field", async () => {
    const { onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.type(screen.getByLabelText("Reason"), "Refunded{Enter}");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.update).toHaveBeenCalledWith({
      voided_at: expect.any(String),
      void_reason: "Refunded",
    });
  });

  it("doesn't send unsaved form changes along with a void", async () => {
    const { onSaved, user } = setup();
    await user.type(screen.getByLabelText("Note"), " and gum");
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.type(screen.getByLabelText("Reason"), "Entered twice");
    await user.click(screen.getByRole("button", { name: "Yes, void" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(Object.keys(db.update.mock.calls[0][0]).sort()).toEqual(["void_reason", "voided_at"]);
  });

  it("lets the parent back out of a void", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    // Focus goes back to "Void entry", not to the page behind the dialog.
    expect(screen.getByRole("button", { name: "Void entry" })).toHaveFocus();
    expect(screen.queryByLabelText("Reason")).not.toBeInTheDocument();
    expect(db.update).not.toHaveBeenCalled();
  });

  it("clears a void error when the parent cancels", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.click(screen.getByRole("button", { name: "Yes, void" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Give a reason");
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the database's refusal when the entry was already voided", async () => {
    db.select.mockResolvedValueOnce({
      data: null,
      error: { message: "This entry was voided, so it can't be changed." },
    });
    const { onClose, onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.type(screen.getByLabelText("Reason"), "Entered twice");
    await user.click(screen.getByRole("button", { name: "Yes, void" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("This entry was voided");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("EditTransactionModal for one side of a transfer", () => {
  const outgoing: EditableEntry = {
    ...withdrawal,
    note: null,
    transfer_id: "transfer-1",
    transfer_account_name: "Savings",
  };

  it("hides the in/out toggle and says both sides change", () => {
    setup(outgoing);
    expect(screen.getByRole("dialog", { name: "Edit transfer" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "+ Money in" })).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Transfer to Savings. Changes to the amount, date, or note also update the Savings side.",
    );
  });

  it("keeps the outgoing sign when the amount changes", async () => {
    const { onSaved, user } = setup(outgoing);
    const amount = screen.getByLabelText("Amount");
    await user.clear(amount);
    await user.type(amount, "7");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.update).toHaveBeenCalledWith({ amount_cents: -700 });
  });

  it("warns that voiding voids both sides", async () => {
    const { onSaved, user } = setup(outgoing);
    await user.click(screen.getByRole("button", { name: "Void transfer" }));
    expect(
      screen.getByText(/Both sides \(here and in Savings\) stay in the history/),
    ).toBeInTheDocument();
    await user.type(screen.getByLabelText("Reason"), "Wrong account");
    await user.click(screen.getByRole("button", { name: "Yes, void" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    // One update: the database voids the Savings side with the same reason.
    expect(db.update).toHaveBeenCalledTimes(1);
    expect(db.update).toHaveBeenCalledWith({
      voided_at: expect.any(String),
      void_reason: "Wrong account",
    });
  });

  it("uses the single-entry wording when the other account is gone", async () => {
    const { user } = setup({ ...outgoing, transfer_account_name: null });
    await user.click(screen.getByRole("button", { name: "Void transfer" }));
    expect(screen.getByText(/Void this entry\?/)).toBeInTheDocument();
  });

  it("says only this side changes when the other account is gone", () => {
    setup({ ...outgoing, transfer_account_name: null });
    expect(screen.getByRole("status")).toHaveTextContent(
      "Transfer to a deleted account. The other account was deleted, so only this side changes.",
    );
  });
});
