import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dateInputToIso } from "../lib/format";
import { TransferModal, type TransferSource } from "./TransferModal";

// Stand-ins for the two Supabase calls the modal makes: listing the kid's
// other accounts (from().select().eq().neq().order()) and the RPC.
const db = vi.hoisted(() => {
  const order = vi.fn();
  const neq = vi.fn(() => ({ order }));
  const eq = vi.fn(() => ({ neq }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const rpc = vi.fn();
  return { from, select, eq, neq, order, rpc };
});
vi.mock("../lib/supabase", () => ({ supabase: { from: db.from, rpc: db.rpc } }));

const spending: TransferSource = {
  account_id: "acct-1",
  name: "Spending",
  balance_cents: 1000,
  kid_user_id: "kid-1",
};

function setup(targets: { account_id: string; name: string }[]) {
  db.order.mockResolvedValue({ data: targets, error: null });
  const onClose = vi.fn();
  const onTransferred = vi.fn();
  render(<TransferModal from={spending} onClose={onClose} onTransferred={onTransferred} />);
  return { onClose, onTransferred, user: userEvent.setup() };
}

const savingsOnly = [{ account_id: "acct-2", name: "Savings" }];
const twoTargets = [
  { account_id: "acct-2", name: "Savings" },
  { account_id: "acct-3", name: "Gift card" },
];

beforeEach(() => {
  vi.clearAllMocks();
  db.rpc.mockResolvedValue({ data: "transfer-1", error: null });
});

describe("TransferModal", () => {
  it("offers only the same kid's other accounts", async () => {
    setup(twoTargets);
    expect(await screen.findByRole("option", { name: "Savings" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Gift card" })).toBeInTheDocument();
    expect(db.from).toHaveBeenCalledWith("account_balances");
    expect(db.eq).toHaveBeenCalledWith("kid_user_id", "kid-1");
    expect(db.neq).toHaveBeenCalledWith("account_id", "acct-1");
    expect(screen.getByText(/available/)).toHaveTextContent("From Spending · $10.00 available");
  });

  it("preselects the destination when there is only one", async () => {
    setup(savingsOnly);
    await screen.findByRole("option", { name: "Savings" });
    expect(screen.getByLabelText("To")).toHaveValue("acct-2");
  });

  it("asks for a destination when there are several", async () => {
    const { user } = setup(twoTargets);
    await screen.findByRole("option", { name: "Savings" });
    await user.type(screen.getByLabelText("Amount"), "5");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Pick an account to move the money to.");
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("won't move more than the balance", async () => {
    const { user } = setup(savingsOnly);
    await screen.findByRole("option", { name: "Savings" });
    await user.type(screen.getByLabelText("Amount"), "10.01");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "That's more than the $10.00 in this account.",
    );
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("moves the money with one transfer_funds call", async () => {
    const { onClose, onTransferred, user } = setup(twoTargets);
    await screen.findByRole("option", { name: "Savings" });
    await user.selectOptions(screen.getByLabelText("To"), "acct-3");
    await user.type(screen.getByLabelText("Amount"), "10");
    fireEvent.change(screen.getByLabelText("Date"), { target: { value: "2026-11-20" } });
    await user.type(screen.getByLabelText("Note"), "  Gift card top-up  ");
    await user.click(screen.getByRole("button", { name: "Transfer" }));

    await waitFor(() => expect(onTransferred).toHaveBeenCalled());
    expect(db.rpc).toHaveBeenCalledWith("transfer_funds", {
      p_from_account: "acct-1",
      p_to_account: "acct-3",
      p_amount_cents: 1000,
      p_note: "Gift card top-up",
      p_occurred_at: dateInputToIso("2026-11-20"),
    });
    expect(onClose).toHaveBeenCalled();
  });

  it("leaves out a blank note so the database stores none", async () => {
    const { onTransferred, user } = setup(savingsOnly);
    await screen.findByRole("option", { name: "Savings" });
    await user.type(screen.getByLabelText("Amount"), "1");
    await user.click(screen.getByRole("button", { name: "Transfer" }));
    await waitFor(() => expect(onTransferred).toHaveBeenCalled());
    expect(db.rpc.mock.calls[0][1].p_note).toBeUndefined();
  });

  it("shows the database's refusal and stays open", async () => {
    db.rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "Not enough money in Spending. The most you can move is $4.00." },
    });
    const { onClose, onTransferred, user } = setup(savingsOnly);
    await screen.findByRole("option", { name: "Savings" });
    await user.type(screen.getByLabelText("Amount"), "5");
    await user.click(screen.getByRole("button", { name: "Transfer" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The most you can move is $4.00.");
    expect(onTransferred).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("explains when the kid has no other account", async () => {
    setup([]);
    // (findByText, not the "status" role: the loading spinner has that role too.)
    expect(await screen.findByText(/is this kid's only account/)).toHaveTextContent(
      "Spending is this kid's only account.",
    );
    expect(screen.queryByRole("button", { name: "Transfer" })).not.toBeInTheDocument();
  });
});
