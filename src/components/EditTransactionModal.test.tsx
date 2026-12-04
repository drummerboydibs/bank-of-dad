import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { dateInputToIso } from "../lib/format";
import { EditTransactionModal, type EditableEntry } from "./EditTransactionModal";

// A stand-in for the Supabase query builder. Both update and delete end in
// .eq("id", …).select("id"), which resolves to { data, error }.
const db = vi.hoisted(() => {
  const select = vi.fn();
  const eq = vi.fn(() => ({ select }));
  const update = vi.fn(() => ({ eq }));
  const remove = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ update, delete: remove }));
  return { from, update, remove, eq, select };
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

  it("explains when the entry was already deleted elsewhere", async () => {
    db.select.mockResolvedValueOnce({ data: [], error: null });
    const { onSaved, user } = setup();
    await user.type(screen.getByLabelText("Note"), "!");
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("no longer exists");
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("asks for confirmation before deleting", async () => {
    const { onClose, onSaved, user } = setup();
    await user.click(screen.getByRole("button", { name: "Delete entry" }));
    expect(db.remove).not.toHaveBeenCalled();
    expect(screen.getByText(/can't be undone/)).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Yes, delete" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(db.remove).toHaveBeenCalled();
    expect(db.eq).toHaveBeenCalledWith("id", "tx-1");
    expect(onClose).toHaveBeenCalled();
  });

  it("lets the parent back out of a delete", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Delete entry" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByRole("button", { name: "Delete entry" })).toBeInTheDocument();
    expect(db.remove).not.toHaveBeenCalled();
  });
});
