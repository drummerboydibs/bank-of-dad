-- ============================================================================
-- Ledger integrity fixes from the code review of PRs #24-#26.
--
-- NOTE: builds on 20261204130000_void_reasons.sql; apply that first.
--
--   1. A transfer's two sides must match when the transaction commits: the
--      amounts add up to zero, and the date, note, and void state are the
--      same. One statement that changes both sides differently (a bulk upsert
--      through the API) could otherwise leave them out of step.
--   2. edited_by and voided_by reference auth.users the same way created_by
--      does, with no ON DELETE action. ON DELETE SET NULL fought the
--      triggers: on a voided row the guard refused it, and on an edited row
--      the edit stamp put the deleted id back.
--   3. A new entry can't arrive with edit or void stamps or a backdated
--      created_at. The triggers that guard those columns now also run on
--      INSERT.
--   4. Raising a transfer's amount locks the source account before checking
--      its balance, as transfer_funds does, so two changes made at the same
--      time can't both pass the check.
--   5. A void reason is trimmed of all whitespace, not only spaces, so the
--      database applies the same rule as the app.
--   6. The two SECURITY DEFINER ledger triggers use an empty search_path and
--      name every table with its schema.
--
-- Each fix has a test in supabase/tests (run with `npm run test:db`).
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 2. Same ON DELETE rule as created_by. Deleting a parent's login is refused
--    while their name is on ledger entries, as it already was for entries
--    they created.
-- ---------------------------------------------------------------------------
alter table public.transactions drop constraint if exists transactions_edited_by_fkey;
alter table public.transactions
  add constraint transactions_edited_by_fkey foreign key (edited_by) references auth.users (id);
alter table public.transactions drop constraint if exists transactions_voided_by_fkey;
alter table public.transactions
  add constraint transactions_voided_by_fkey foreign key (voided_by) references auth.users (id);

-- ---------------------------------------------------------------------------
-- 3, 5, 6. Void guard: clears void columns on INSERT, trims every kind of
-- whitespace from the reason, and uses an empty search_path.
-- ---------------------------------------------------------------------------
create or replace function app.guard_voids()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- An entry is voided by a parent after it exists, never on the way in.
    new.voided_at      := null;
    new.voided_by      := null;
    new.voided_by_name := null;
    new.void_reason    := null;
    return new;
  end if;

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

  -- \s also matches tabs and newlines; btrim() would trim only spaces.
  new.void_reason := nullif(regexp_replace(new.void_reason, '^\s+|\s+$', '', 'g'), '');
  if new.void_reason is null then
    raise exception 'Give a reason for voiding this entry.';
  end if;
  if char_length(new.void_reason) > 280 then
    raise exception 'Keep the reason to 280 characters or fewer.';
  end if;

  -- The server's clock and the caller's identity, not the client's values.
  new.voided_at := now();
  new.voided_by := auth.uid();
  select m.display_name into new.voided_by_name
    from public.household_members m
   where m.user_id = auth.uid();
  return new;
end
$$;

revoke all on function app.guard_voids() from public;
revoke all on function app.guard_voids() from anon, authenticated;

drop trigger if exists trg_guard_voids on public.transactions;
create trigger trg_guard_voids
  before insert or update on public.transactions
  for each row execute function app.guard_voids();

alter table public.transactions drop constraint if exists transactions_void_reason_check;
alter table public.transactions
  add constraint transactions_void_reason_check
  check (
    (voided_at is null and void_reason is null)
    or (
      voided_at is not null
      and void_reason is not null      -- a CHECK passes on NULL, so say it
      and void_reason ~ '\S'           -- something besides whitespace
      and char_length(void_reason) <= 280
    )
  );

-- ---------------------------------------------------------------------------
-- 3, 6. Edit stamp: clears the edit marker and sets created_at on INSERT, and
-- uses an empty search_path. The UPDATE path is unchanged.
-- ---------------------------------------------------------------------------
create or replace function app.stamp_transaction_edit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- A new entry hasn't been edited, and it was recorded now.
    new.edited_at      := null;
    new.edited_by      := null;
    new.edited_by_name := null;
    new.created_at     := now();
    return new;
  end if;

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
    select m.display_name into new.edited_by_name
      from public.household_members m
     where m.user_id = auth.uid();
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

revoke all on function app.stamp_transaction_edit() from public;
revoke all on function app.stamp_transaction_edit() from anon, authenticated;

drop trigger if exists trg_stamp_transaction_edit on public.transactions;
create trigger trg_stamp_transaction_edit
  before insert or update on public.transactions
  for each row execute function app.stamp_transaction_edit();

-- ---------------------------------------------------------------------------
-- 4. Transfers: lock the source account before the balance check. Same
-- function as in 20261204130000_void_reasons.sql, plus the lock.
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
    -- Wait for any transfer or other raise out of this account to finish, so
    -- the sum below includes it (transfer_funds takes the same lock).
    perform 1 from public.accounts where id = v_source for update;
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
-- 1. A transfer's two sides must match at commit.
--
-- A deferred constraint trigger runs when the transaction commits, after
-- trg_sync_transfer_legs has mirrored every change, so it judges the final
-- state. SECURITY DEFINER so RLS can't hide a side from the count.
-- ---------------------------------------------------------------------------
create or replace function app.check_transfer_pair()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sides bigint;
begin
  select count(*) into v_sides
    from public.transactions
   where transfer_id = new.transfer_id;

  if v_sides > 2 then
    raise exception 'A transfer can only have two sides.';
  end if;
  if v_sides < 2 then
    -- The other account was deleted and its side with it, or this row was
    -- deleted later in the same transaction.
    return null;
  end if;

  if not exists (
    select 1
      from public.transactions a
      join public.transactions b
        on b.transfer_id = a.transfer_id and b.id > a.id
     where a.transfer_id = new.transfer_id
       and a.amount_cents + b.amount_cents = 0
       and a.account_id <> b.account_id
       and a.occurred_at = b.occurred_at
       and a.note is not distinct from b.note
       and (a.voided_at is null) = (b.voided_at is null)
       and a.void_reason is not distinct from b.void_reason
  ) then
    raise exception 'The two sides of a transfer must match. Change one side at a time.';
  end if;

  return null;
end
$$;

revoke all on function app.check_transfer_pair() from public;
revoke all on function app.check_transfer_pair() from anon, authenticated;

-- Named to sort after trg_sync_transfer_legs: if constraints are set to
-- IMMEDIATE, AFTER triggers for the same row fire in name order, and the
-- check must see the mirrored side.
drop trigger if exists trg_verify_transfer_pair on public.transactions;
create constraint trigger trg_verify_transfer_pair
  after insert or update on public.transactions
  deferrable initially deferred
  for each row
  when (new.transfer_id is not null)
  execute function app.check_transfer_pair();
