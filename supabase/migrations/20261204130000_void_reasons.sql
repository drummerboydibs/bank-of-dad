-- ============================================================================
-- A void needs a reason (follow-up to 20261204120000_void_entries.sql).
--
-- NOTE: builds on 20261204120000_void_entries.sql; apply that first.
--
-- A parent who voids an entry says why ("Entered twice", "Refunded"). The
-- reason shows under the crossed-out entry in history and Reports, so a kid
-- can see why money they saw earlier no longer counts.
--
--   * New column void_reason. trg_guard_voids trims it and requires 1-280
--     characters on every void, and clears it on rows that aren't voided.
--   * A check constraint backs that up: a row has a reason exactly when it
--     is voided.
--   * Voiding one side of a transfer copies the reason to the other side.
--   * transactions_with_balance gains void_reason.
-- ============================================================================

alter table public.transactions
  add column if not exists void_reason text;

comment on column public.transactions.void_reason is
  'Why a parent voided this entry. Required on a void (1-280 characters, '
  'trimmed by trg_guard_voids); NULL while the entry counts.';

-- ---------------------------------------------------------------------------
-- Guard: same as in 20261204120000_void_entries.sql, plus the reason.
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
    new.void_reason    := null;
    return new;
  end if;

  -- A void changes nothing else about the entry.
  if (new.account_id, new.amount_cents, new.note, new.occurred_at, new.transfer_id)
     is distinct from
     (old.account_id, old.amount_cents, old.note, old.occurred_at, old.transfer_id) then
    raise exception 'Void an entry on its own, without other changes.';
  end if;

  new.void_reason := nullif(btrim(new.void_reason), '');
  if new.void_reason is null then
    raise exception 'Give a reason for voiding this entry.';
  end if;
  if char_length(new.void_reason) > 280 then
    raise exception 'Keep the reason to 280 characters or fewer.';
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

-- Backs up the guard: a row has a reason exactly when it is voided. Adding it
-- fails if a row was voided before this migration (it has no reason); the
-- live database had no voided rows.
-- `void_reason is not null` must be spelled out: a CHECK passes when its
-- expression is NULL, and char_length(NULL) is NULL, not false.
alter table public.transactions
  drop constraint if exists transactions_void_reason_check;
alter table public.transactions
  add constraint transactions_void_reason_check
  check (
    (voided_at is null and void_reason is null)
    or (
      voided_at is not null
      and void_reason is not null
      and char_length(btrim(void_reason)) between 1 and 280
    )
  );

-- ---------------------------------------------------------------------------
-- Transfers: the other side is voided with the same reason. Same function as
-- in 20261204120000_void_entries.sql, plus void_reason in the void branch.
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
       set voided_at   = new.voided_at,
           void_reason = new.void_reason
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

-- ---------------------------------------------------------------------------
-- Ledger view: add void_reason. security_invoker = true is REQUIRED (see
-- 20260617120100_account_colors.sql).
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
    t.voided_by_name,
    t.void_reason
   FROM transactions t
     LEFT JOIN transactions p ON p.transfer_id = t.transfer_id AND p.id <> t.id
     LEFT JOIN accounts pa ON pa.id = p.account_id;
