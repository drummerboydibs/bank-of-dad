-- ============================================================================
-- Issue #23 — Move money between one kid's own accounts.
-- https://github.com/drummerboydibs/bank-of-dad/issues/23
--
-- NOTE: builds on 20261128120000_transaction_edits.sql (#22). The view below
--       keeps the edited_* columns added there; apply that migration first.
--
-- A transfer is two ordinary ledger rows that share a transfer_id: money out of
-- the source account and the same amount into the destination. Keeping them as
-- normal rows means balances, running balances, and Reports need no changes.
--
--   * public.transfer_funds() creates both rows in one database transaction,
--     so a failure can never leave money taken out but not put in. It refuses
--     to move more than the source account's current balance.
--   * Triggers keep the two rows in step after that: editing one row's amount,
--     date, or note updates the other, and deleting one deletes both.
--   * Only parents can transfer. transfer_funds runs as the caller
--     (SECURITY INVOKER), so the existing RLS policies apply to every read and
--     write it makes, on top of its own explicit checks.
-- ============================================================================

alter table public.transactions
  add column if not exists transfer_id uuid;

comment on column public.transactions.transfer_id is
  'Shared by the two rows of a transfer between one kid''s accounts. NULL for '
  'ordinary deposits and withdrawals. Set only by transfer_funds().';

create index if not exists transactions_transfer_id_idx
  on public.transactions (transfer_id)
  where transfer_id is not null;

-- ---------------------------------------------------------------------------
-- Guard: transfer rows are created only by transfer_funds() and keep their
-- link, account, and direction for life. Without this, a direct API insert
-- could attach a row to someone else's transfer_id.
-- ---------------------------------------------------------------------------
create or replace function app.guard_transfer_legs()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.transfer_id is not null
       and coalesce(current_setting('app.transfer_rpc', true), '') <> 'on' then
      raise exception 'Transfers must be created with transfer_funds().';
    end if;
    return new;
  end if;

  if new.transfer_id is distinct from old.transfer_id then
    raise exception 'A transfer''s link can''t be changed.';
  end if;
  if old.transfer_id is not null then
    if new.account_id <> old.account_id then
      raise exception 'A transfer can''t be moved to another account. Delete it and make a new one.';
    end if;
    if sign(new.amount_cents) <> sign(old.amount_cents) then
      raise exception 'A transfer can''t switch direction. Delete it and make a new one.';
    end if;
  end if;
  return new;
end
$$;

revoke all on function app.guard_transfer_legs() from public;
revoke all on function app.guard_transfer_legs() from anon, authenticated;

drop trigger if exists trg_guard_transfer_legs on public.transactions;
create trigger trg_guard_transfer_legs
  before insert or update on public.transactions
  for each row execute function app.guard_transfer_legs();

-- ---------------------------------------------------------------------------
-- Sync: keep the two rows of a transfer in step.
--
-- Runs as the caller (SECURITY INVOKER), so the mirrored write is still
-- checked by RLS. It reacts only to the caller's own statement
-- (pg_trigger_depth() = 1), which stops the mirrored write from mirroring
-- back.
--
-- Deleting a whole account cascades to its rows, and Postgres queues those
-- cascaded triggers at the caller's own depth, so the depth check can't tell
-- them apart. Instead, a deleted row whose account is gone is treated as part
-- of an account delete: the other account's row and history are left alone.
-- ---------------------------------------------------------------------------
create or replace function app.sync_transfer_legs()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_source  uuid;
  v_balance numeric;
  v_name    text;
begin
  if pg_trigger_depth() > 1 then
    return null;
  end if;

  if tg_op = 'DELETE' then
    if old.transfer_id is not null
       and exists (select 1 from public.accounts where id = old.account_id) then
      delete from public.transactions
       where transfer_id = old.transfer_id
         and id <> old.id;
    end if;
    return null;
  end if;

  if new.transfer_id is null then
    return null;
  end if;

  update public.transactions
     set amount_cents = -new.amount_cents,
         occurred_at  = new.occurred_at,
         note         = new.note
   where transfer_id = new.transfer_id
     and id <> new.id
     and (amount_cents, occurred_at, note)
         is distinct from (-new.amount_cents, new.occurred_at, new.note);

  -- Raising the amount moves more money, so apply transfer_funds' rule: the
  -- source account can't end up below $0 because of this transfer.
  if abs(new.amount_cents) > abs(old.amount_cents) then
    select account_id into v_source
      from public.transactions
     where transfer_id = new.transfer_id
       and amount_cents < 0;
    select coalesce(sum(amount_cents), 0) into v_balance
      from public.transactions
     where account_id = v_source;
    if v_balance < 0 then
      select name into v_name from public.accounts where id = v_source;
      raise exception 'Not enough money in % for that transfer.', coalesce(v_name, 'the account');
    end if;
  end if;

  return null;
end
$$;

revoke all on function app.sync_transfer_legs() from public;
revoke all on function app.sync_transfer_legs() from anon, authenticated;

drop trigger if exists trg_sync_transfer_legs on public.transactions;
create trigger trg_sync_transfer_legs
  after update or delete on public.transactions
  for each row execute function app.sync_transfer_legs();

-- ---------------------------------------------------------------------------
-- transfer_funds: move money from one of a kid's accounts to another.
-- Returns the new transfer_id.
-- ---------------------------------------------------------------------------
create or replace function public.transfer_funds(
  p_from_account uuid,
  p_to_account   uuid,
  p_amount_cents bigint,
  p_note         text        default null,
  p_occurred_at  timestamptz default now()
) returns uuid
language plpgsql
security invoker
set search_path = public, app
as $$
declare
  v_from     public.accounts%rowtype;
  v_to       public.accounts%rowtype;
  v_balance  numeric;
  v_transfer uuid := gen_random_uuid();
  v_note     text := nullif(btrim(p_note), '');
begin
  if not app.is_parent() then
    raise exception 'Only parents can move money.';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Enter an amount greater than $0.';
  end if;
  if p_from_account = p_to_account then
    raise exception 'Pick two different accounts.';
  end if;

  -- Lock both accounts, in a fixed order so two transfers can't deadlock. A
  -- second transfer out of the same account waits here, then sees the lower
  -- balance. (RLS hides accounts outside the caller's household, so those
  -- simply aren't found.)
  perform 1
     from public.accounts
    where id in (p_from_account, p_to_account)
    order by id
      for update;

  select * into v_from from public.accounts where id = p_from_account;
  select * into v_to   from public.accounts where id = p_to_account;
  if v_from.id is null or v_to.id is null then
    raise exception 'Account not found.';
  end if;
  if v_from.kid_user_id <> v_to.kid_user_id then
    raise exception 'Money can only move between the same kid''s accounts.';
  end if;

  select coalesce(sum(amount_cents), 0) into v_balance
    from public.transactions
   where account_id = p_from_account;
  if p_amount_cents > v_balance then
    raise exception 'Not enough money in %. The most you can move is $%.',
      v_from.name, to_char(greatest(v_balance, 0) / 100.0, 'FM999,999,990.00');
  end if;

  -- Lets trg_guard_transfer_legs accept rows with a transfer_id. Local to this
  -- transaction, and switched off again right after.
  perform set_config('app.transfer_rpc', 'on', true);
  insert into public.transactions (account_id, amount_cents, note, occurred_at, transfer_id)
  values
    (p_from_account, -p_amount_cents, v_note, coalesce(p_occurred_at, now()), v_transfer),
    (p_to_account,    p_amount_cents, v_note, coalesce(p_occurred_at, now()), v_transfer);
  perform set_config('app.transfer_rpc', 'off', true);

  return v_transfer;
end
$$;

-- Signed-in callers only; the body still requires a parent.
revoke all     on function public.transfer_funds(uuid, uuid, bigint, text, timestamptz) from public;
revoke execute on function public.transfer_funds(uuid, uuid, bigint, text, timestamptz) from anon;
grant  execute on function public.transfer_funds(uuid, uuid, bigint, text, timestamptz) to authenticated;

-- ---------------------------------------------------------------------------
-- Ledger view: expose the link and the other account's name so history can
-- read "Transfer to Savings". The two-row join adds no rows: a transfer has
-- exactly one other row. security_invoker = true is REQUIRED (see #22).
-- ---------------------------------------------------------------------------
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
    t.edited_by_name,
    t.transfer_id,
    pa.name AS transfer_account_name
   FROM transactions t
     LEFT JOIN transactions p ON p.transfer_id = t.transfer_id AND p.id <> t.id
     LEFT JOIN accounts pa ON pa.id = p.account_id;
