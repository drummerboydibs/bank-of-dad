import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import AccountLedger from "./AccountLedger";
import type { LedgerEntryRow } from "../components/LedgerEntry";

// A stand-in for the Supabase reads the page makes (chained builders that
// resolve to { data, error }) and the update the edit dialog sends.
const db = vi.hoisted(() => {
  const state = {
    role: "parent" as "parent" | "kid",
    account: null as Record<string, unknown> | null,
    kid: null as Record<string, unknown> | null,
    rows: [] as unknown[],
  };
  const update = vi.fn();
  const tables: string[] = [];
  function from(table: string) {
    tables.push(table);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const query: any = {};
    for (const method of ["select", "eq", "order"]) query[method] = () => query;
    query.maybeSingle = () =>
      Promise.resolve({
        data: table === "household_members" ? state.kid : state.account,
        error: null,
      });
    query.then = (resolve: (v: unknown) => unknown) =>
      Promise.resolve({
        data: table === "transactions_with_balance" ? state.rows : [],
        error: null,
      }).then(resolve);
    query.update = (patch: unknown) => {
      update(patch);
      return {
        eq: () => ({ select: () => Promise.resolve({ data: [{ id: "tx-1" }], error: null }) }),
      };
    };
    return query;
  }
  return { state, from, update, tables };
});
vi.mock("../lib/supabase", () => ({ supabase: { from: db.from } }));
vi.mock("../context/AuthContext", () => ({ useAuth: () => ({ role: db.state.role }) }));

const allowance: LedgerEntryRow = {
  id: "tx-1",
  amount_cents: 500,
  note: "Allowance",
  occurred_at: "2026-11-01T17:00:00Z",
  created_by_name: "Dad",
  running_balance_cents: 500,
  edited_at: null,
  edited_by_name: null,
  transfer_id: null,
  transfer_account_name: null,
  voided_at: null,
  voided_by_name: null,
  void_reason: null,
};

function renderPage() {
  render(
    <MemoryRouter initialEntries={["/app/account/acct-1"]}>
      <Routes>
        <Route path="/app/account/:accountId" element={<AccountLedger />} />
      </Routes>
    </MemoryRouter>,
  );
  return userEvent.setup();
}

beforeEach(() => {
  vi.clearAllMocks();
  db.tables.length = 0;
  db.state.role = "parent";
  db.state.kid = { user_id: "kid-1", display_name: "Sam", color: "violet", avatar: null };
  db.state.account = {
    name: "Spending",
    kid_user_id: "kid-1",
    balance_cents: 500,
    color: null,
    account_type: null,
    brand: null,
  };
  db.state.rows = [allowance];
});

describe("AccountLedger: whose account this is", () => {
  it("shows a parent the kid's name as the page heading", async () => {
    renderPage();
    expect(await screen.findByRole("heading", { level: 1, name: "Sam" })).toBeInTheDocument();
  });

  it("links a parent back to the kid's page, by name", async () => {
    renderPage();
    const back = await screen.findByRole("link", { name: "Sam's accounts" });
    expect(back).toHaveAttribute("href", "/app/kid/kid-1");
    expect(screen.queryByRole("link", { name: "Home" })).not.toBeInTheDocument();
  });

  it("doesn't show a kid their own name or look it up", async () => {
    db.state.role = "kid";
    renderPage();
    expect(await screen.findByRole("link", { name: "Home" })).toHaveAttribute("href", "/app");
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(db.tables).not.toContain("household_members");
  });

  it("falls back to Home if the kid can't be found", async () => {
    db.state.kid = null;
    renderPage();
    expect(await screen.findByRole("link", { name: "Home" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });

  it("looks the kid up once, not again after each save", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: /Allowance/ }));
    await user.type(within(screen.getByRole("dialog")).getByLabelText("Note"), "!");
    await user.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(db.tables.filter((t) => t === "account_balances")).toHaveLength(2));
    expect(db.tables.filter((t) => t === "household_members")).toHaveLength(1);
    expect(screen.getByRole("heading", { level: 1, name: "Sam" })).toBeInTheDocument();
  });
});

describe("AccountLedger focus after a change", () => {
  it("returns focus to the entry after an edit", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: /Allowance/ }));
    // The add-money form has a Note field too; use the dialog's.
    await user.type(within(screen.getByRole("dialog")).getByLabelText("Note"), "!");
    db.state.rows = [{ ...allowance, note: "Allowance!", edited_by_name: "Dad" }];
    await user.click(screen.getByRole("button", { name: "Save changes" }));

    const entry = await screen.findByRole("button", { name: /Allowance!/ });
    await waitFor(() => expect(entry).toHaveFocus());
  });

  it("focuses the voided entry, which is no longer a button", async () => {
    const user = renderPage();
    await user.click(await screen.findByRole("button", { name: /Allowance/ }));
    await user.click(screen.getByRole("button", { name: "Void entry" }));
    await user.type(screen.getByLabelText("Reason"), "Entered twice");
    db.state.rows = [
      {
        ...allowance,
        voided_at: "2026-11-02T12:00:00Z",
        voided_by_name: "Mom",
        void_reason: "Entered twice",
      },
    ];
    await user.click(screen.getByRole("button", { name: "Yes, void" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(document.activeElement).toHaveAttribute("id", "entry-tx-1"));
    expect(document.activeElement?.tagName).toBe("DIV");
    expect(document.activeElement).toHaveTextContent("voided by Mom");
    expect(document.activeElement).toHaveTextContent("Reason: Entered twice");
  });
});
