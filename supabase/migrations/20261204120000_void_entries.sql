-- ============================================================================
-- Void ledger entries instead of deleting them (follow-up to #22 / #23).
--
-- NOTE: builds on 20261128120000_transaction_edits.sql and
--       20261128130000_transfers.sql; apply those first.
--
-- A voided entry stays in the history, crossed out with "voided by <name>",
-- and stops counting toward balances. Like a bank, the app no longer erases
-- ledger rows, so a kid can always see what happened to their money.
--
--   * New columns voided_at / voided_by / voided_by_name. A parent voids an
--     entry with an ordinary UPDATE that sets voided_at; trg_guard_voids
--     stamps the real time and the parent's name, and freezes the row after.
--   * Voiding is final: a voided row can't be edited or un-voided.
--   * Voiding one side of a transfer voids the other (trg_sync_transfer_legs).
--   * Balances, running balances, and the transfer balance rule ignore voided
--     rows.
--   * Hard deletes are gone for app users: the transactions_delete policy and
--     the DELETE privilege are removed. Deleting a whole account or kid still
--     removes their rows through the FK cascade, which runs as the table owner.
-- ============================================================================

alter table public.transactions
  add column if not exists voided_at      timestamptz,
  add column if not exists voided_by      uuid references auth.users (id) on delete set null,
  add column if not exists voided_by_name text;

comment on column public.transactions.voided_at is
  'When a parent voided this entry. NULL = counts toward the balance. A voided '
  'entry stays in history but is excluded from balances, and can''t change.';
comment on column public.transactions.voided_by is
  'Who voided the entry (auth user id). Set by trg_guard_voids.';
comment on column public.transactions.voided_by_name is
  'Display name of the parent who voided the entry, copied at void time.';

-- ---------------------------------------------------------------------------
-- Guard: stamp a void, and freeze voided rows.
-- Fires before trg_stamp_transaction_edit (triggers of the same kind run in
-- name order), so a void never counts as an "edit".
-- ---------------------------------------------------------------------------
create or replace function app.guard_voids()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.voided_at is not null then
    raise exception 'This entry was voided, so it can''t be changed.';
  end if;

  if new.voided_at is null then
    -- Not a void: keep the void columns empty, whatever the client sent.
    new.voided_by      := null;
    new.voided_by_name := null;
    return new;
  end if;

  -- A void changes nothing else about the entry.
  if (new.account_id, new.amount_cents, new.note, new.occurred_at, new.transfer_id)
     is distinct from
     (old.account_id, old.amount_cents, old.note, old.occurred_at, old.transfer_id) then
    raise exception 'Void an entry on its own, without other changes.';
  end if;

  -- The server's clock and the caller's identity, not the client's values.
  new.voided_at := now();
  new.voided_by := auth.uid();
  select display_name into new.voided_by_name
    from public.household_members
   where user_id = auth.uid();
  return new;
end
$$;

revoke all on function app.guard_voids() from public;
revoke all on function app.guard_voids() from anon, authenticated;

drop trigger if exists trg_guard_voids on public.transactions;
create trigger trg_guard_voids
  before update on public.transactions
  for each row execute function app.guard_voids();

-- ---------------------------------------------------------------------------
-- No more hard deletes from the app. Without a DELETE policy RLS would only
-- turn a delete into a silent no-op; revoking the privilege makes it an error.
-- ---------------------------------------------------------------------------
drop policy if exists transactions_delete on public.transactions;
revoke delete on public.transactions from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Transfers: mirror a void to the other side, and leave voided rows out of
-- the balance rule. Same function as in 20261128130000_transfers.sql, plus
-- the void branch and the `voided_at is null` filter.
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
    -- Only the service role (or an account/kid delete) can delete rows now.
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

  -- trg_guard_voids rejects any change to a row that was already voided, so
  -- a non-null voided_at here means this statement just voided it.
  if new.voided_at is not null then
    update public.transactions
       set voided_at = new.voided_at
     where transfer_id = new.transfer_id
       and id <> new.id
       and voided_at is null;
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

  if abs(new.amount_cents) > abs(old.amount_cents) then
    select account_id into v_source
      from public.transactions
     where transfer_id = new.transfer_id
       and amount_cents < 0;
    select coalesce(sum(amount_cents), 0) into v_balance
      from public.transactions
     where account_id = v_source
       and voided_at is null;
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

-- Same guard as in 20261128130000_transfers.sql; its messages now point to
-- voiding, since a transfer can no longer be deleted.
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
      raise exception 'A transfer can''t be moved to another account. Void it and make a new one.';
    end if;
    if sign(new.amount_cents) <> sign(old.amount_cents) then
      raise exception 'A transfer can''t switch direction. Void it and make a new one.';
    end if;
  end if;
  return new;
end
$$;

revoke all on function app.guard_transfer_legs() from public;
revoke all on function app.guard_transfer_legs() from anon, authenticated;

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
   where account_id = p_from_account
     and voided_at is null;
  if p_amount_cents > v_balance then
    raise exception 'Not enough money in %. The most you can move is $%.',
      v_from.name, to_char(greatest(v_balance, 0) / 100.0, 'FM999,999,990.00');
  end if;

  perform set_config('app.transfer_rpc', 'on', true);
  insert into public.transactions (account_id, amount_cents, note, occurred_at, transfer_id)
  values
    (p_from_account, -p_amount_cents, v_note, coalesce(p_occurred_at, now()), v_transfer),
    (p_to_account,    p_amount_cents, v_note, coalesce(p_occurred_at, now()), v_transfer);
  perform set_config('app.transfer_rpc', 'off', true);

  return v_transfer;
end
$$;

-- CREATE OR REPLACE keeps the existing grants; re-assert the anon lockdown.
revoke execute on function public.transfer_funds(uuid, uuid, bigint, text, timestamptz) from anon;

-- ---------------------------------------------------------------------------
-- Views: leave voided rows out of every balance. Both keep
-- security_invoker = true (see 20260617120100_account_colors.sql).
-- ---------------------------------------------------------------------------
create or replace view public.account_balances
  with (security_invoker = true) as
 SELECT a.id AS account_id,
    a.household_id,
    a.kid_user_id,
    a.name,
    COALESCE(sum(t.amount_cents), 0::numeric) AS balance_cents,
    count(t.id) AS transaction_count,
    max(t.occurred_at) AS last_activity_at,
    a.color,
    a.account_type,
    a.brand
   FROM accounts a
     LEFT JOIN transactions t ON t.account_id = a.id AND t.voided_at IS NULL
  GROUP BY a.id;

-- A voided row's running balance is the balance just before it, since the row
-- itself adds nothing. The app hides it on voided rows.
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
    COALESCE(sum(t.amount_cents) FILTER (WHERE t.voided_at IS NULL) OVER (
      PARTITION BY t.account_id
      ORDER BY t.occurred_at, t.created_at, t.id
      ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
    ), 0::numeric) AS running_balance_cents,
    t.edited_at,
    t.edited_by_name,
    t.transfer_id,
    pa.name AS transfer_account_name,
    t.voided_at,
    t.voided_by_name
   FROM transactions t
     LEFT JOIN transactions p ON p.transfer_id = t.transfer_id AND p.id <> t.id
     LEFT JOIN accounts pa ON pa.id = p.account_id;
