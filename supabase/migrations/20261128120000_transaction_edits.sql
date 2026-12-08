-- ============================================================================
-- Issue #22 — Parents can edit or delete existing ledger entries.
-- https://github.com/drummerboydibs/bank-of-dad/issues/22
--
-- `transactions` already has parent-scoped UPDATE and DELETE RLS policies
-- (transactions_update / transactions_delete use app.is_parent_of_account),
-- so editing and deleting need no new policy. This migration adds:
--
--   1. A visible "edited" marker (edited_at / edited_by / edited_by_name), so a
--      kid reading their history can tell when a parent changed an entry.
--   2. A BEFORE UPDATE trigger that sets that marker and keeps the original
--      author fields unchanged. An RLS UPDATE policy can't be scoped to
--      columns, so without the trigger a direct API call could rewrite
--      created_by / created_by_name or forge the edit marker.
--   3. The two new display columns on transactions_with_balance.
-- ============================================================================

alter table public.transactions
  add column if not exists edited_at      timestamptz,
  add column if not exists edited_by      uuid references auth.users (id) on delete set null,
  add column if not exists edited_by_name text;

comment on column public.transactions.edited_at is
  'When the amount, note, date, or account last changed. NULL = never edited. '
  'Set by trg_stamp_transaction_edit; client values are ignored.';
comment on column public.transactions.edited_by is
  'Who made the last edit (auth user id). Set by trg_stamp_transaction_edit.';
comment on column public.transactions.edited_by_name is
  'Display name of the last editor, copied at edit time like created_by_name.';

create or replace function app.stamp_transaction_edit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- The author is set once on INSERT by app.set_transaction_actor and must
  -- survive edits.
  new.created_by      := old.created_by;
  new.created_by_name := old.created_by_name;
  new.created_at      := old.created_at;

  if (new.account_id, new.amount_cents, new.note, new.occurred_at)
     is distinct from
     (old.account_id, old.amount_cents, old.note, old.occurred_at) then
    new.edited_at := now();
    new.edited_by := auth.uid();
    -- No matching member (e.g. a service-role call) leaves the name NULL.
    select display_name into new.edited_by_name
      from public.household_members
     where user_id = auth.uid();
  else
    -- Nothing a person would call an edit changed: keep the existing marker,
    -- which also stops a client from forging or clearing it.
    new.edited_at      := old.edited_at;
    new.edited_by      := old.edited_by;
    new.edited_by_name := old.edited_by_name;
  end if;

  return new;
end
$$;

-- Trigger functions are never called directly; Postgres checks EXECUTE only
-- when the trigger is created. Match app.set_transaction_actor's lockdown.
revoke all on function app.stamp_transaction_edit() from public;
revoke all on function app.stamp_transaction_edit() from anon, authenticated;

drop trigger if exists trg_stamp_transaction_edit on public.transactions;
create trigger trg_stamp_transaction_edit
  before update on public.transactions
  for each row execute function app.stamp_transaction_edit();

-- Append the marker to the ledger view. CREATE OR REPLACE VIEW may only add
-- trailing columns, and it drops view options unless they are re-declared:
-- security_invoker = true is REQUIRED so the view applies the caller's RLS.
create or replace view public.transactions_with_balance
  with (security_invoker = true) as
 SELECT t.id,
    t.account_id,
    t.amount_cents,
    t.note,
    t.occurred_at,
    t.created_by,
    t.created_by_name,
    t.created_at,
    sum(t.amount_cents) OVER (
      PARTITION BY t.account_id
      ORDER BY t.occurred_at, t.created_at, t.id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ) AS running_balance_cents,
    t.edited_at,
    t.edited_by_name
   FROM transactions t;
