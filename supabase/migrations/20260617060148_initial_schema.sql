-- Copied from the live project's migration history (supabase_migrations.schema_migrations,
-- version 20260617060148). It was applied through the Supabase MCP before migrations were
-- kept in this repository; it is checked in so the full schema can be rebuilt from this
-- folder, which the SQL tests in supabase/tests do.

-- =====================================================================
-- Bank of Dad — initial schema, security, and helpers
-- =====================================================================

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 100),
  created_by  uuid references auth.users (id),
  created_at  timestamptz not null default now()
);

create table public.household_members (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  user_id       uuid not null references auth.users (id) on delete cascade,
  role          text not null check (role in ('parent','kid')),
  display_name  text not null check (char_length(display_name) between 1 and 60),
  username      text,  -- login handle for kids; null for parents
  created_at    timestamptz not null default now(),
  unique (user_id),                  -- one household per user (v1)
  unique (household_id, username)
);
create index household_members_household_idx on public.household_members (household_id);

create table public.accounts (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  kid_user_id   uuid not null references auth.users (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 60),
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  unique (kid_user_id, name)
);
create index accounts_household_idx on public.accounts (household_id);
create index accounts_kid_idx on public.accounts (kid_user_id);

create table public.transactions (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts (id) on delete cascade,
  amount_cents     bigint not null check (amount_cents <> 0),  -- + money in, - money out
  note             text check (char_length(note) <= 280),
  occurred_at      timestamptz not null default now(),         -- ledger date
  created_by       uuid references auth.users (id),            -- who recorded it
  created_by_name  text,                                       -- denormalized for display
  created_at       timestamptz not null default now()          -- audit time
);
create index transactions_account_idx on public.transactions (account_id, occurred_at);

create table public.invites (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  token         uuid not null unique default gen_random_uuid(),
  role          text not null default 'parent' check (role in ('parent')),
  display_name  text not null,
  email         text,  -- optional hint, not used for delivery
  created_by    uuid references auth.users (id),
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null default (now() + interval '14 days'),
  accepted_at   timestamptz,
  accepted_by   uuid references auth.users (id)
);
create index invites_household_idx on public.invites (household_id);

-- ---------------------------------------------------------------------
-- Security-definer helpers (used in RLS; they bypass RLS to avoid recursion)
-- ---------------------------------------------------------------------

create or replace function public.current_household_id()
returns uuid language sql stable security definer set search_path = public as $$
  select household_id from public.household_members where user_id = auth.uid() limit 1;
$$;

create or replace function public.is_parent()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.household_members
    where user_id = auth.uid() and role = 'parent'
  );
$$;

create or replace function public.can_access_account(p_account_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.accounts a
    join public.household_members m
      on m.household_id = a.household_id and m.user_id = auth.uid()
    where a.id = p_account_id
      and (m.role = 'parent' or a.kid_user_id = auth.uid())
  );
$$;

create or replace function public.is_parent_of_account(p_account_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.accounts a
    join public.household_members m
      on m.household_id = a.household_id and m.user_id = auth.uid()
    where a.id = p_account_id and m.role = 'parent'
  );
$$;

-- Force the actor fields on every transaction insert (prevents spoofing)
create or replace function public.set_transaction_actor()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  select display_name into new.created_by_name
    from public.household_members where user_id = auth.uid();
  return new;
end $$;
create trigger trg_set_transaction_actor
  before insert on public.transactions
  for each row execute function public.set_transaction_actor();

-- ---------------------------------------------------------------------
-- Row Level Security
-- ---------------------------------------------------------------------

alter table public.households        enable row level security;
alter table public.household_members enable row level security;
alter table public.accounts          enable row level security;
alter table public.transactions      enable row level security;
alter table public.invites           enable row level security;

-- households: members can read; parents can rename
create policy households_select on public.households
  for select using (id = public.current_household_id());
create policy households_update on public.households
  for update using (id = public.current_household_id() and public.is_parent())
  with check (id = public.current_household_id() and public.is_parent());

-- household_members: members can read co-members; writes go through SECURITY DEFINER RPCs / edge function
create policy members_select on public.household_members
  for select using (household_id = public.current_household_id());

-- accounts: parents see all household accounts, kids see only their own
create policy accounts_select on public.accounts
  for select using (
    household_id = public.current_household_id()
    and (public.is_parent() or kid_user_id = auth.uid())
  );
create policy accounts_insert on public.accounts
  for insert with check (public.is_parent() and household_id = public.current_household_id());
create policy accounts_update on public.accounts
  for update using (public.is_parent() and household_id = public.current_household_id())
  with check (public.is_parent() and household_id = public.current_household_id());
create policy accounts_delete on public.accounts
  for delete using (public.is_parent() and household_id = public.current_household_id());

-- transactions: read if you can access the account; only parents write
create policy transactions_select on public.transactions
  for select using (public.can_access_account(account_id));
create policy transactions_insert on public.transactions
  for insert with check (public.is_parent_of_account(account_id));
create policy transactions_update on public.transactions
  for update using (public.is_parent_of_account(account_id))
  with check (public.is_parent_of_account(account_id));
create policy transactions_delete on public.transactions
  for delete using (public.is_parent_of_account(account_id));

-- invites: only parents of the household manage them
create policy invites_select on public.invites
  for select using (public.is_parent() and household_id = public.current_household_id());
create policy invites_insert on public.invites
  for insert with check (
    public.is_parent() and household_id = public.current_household_id()
    and created_by = auth.uid()
  );
create policy invites_delete on public.invites
  for delete using (public.is_parent() and household_id = public.current_household_id());

-- ---------------------------------------------------------------------
-- Reporting views (security_invoker => caller's RLS applies)
-- ---------------------------------------------------------------------

-- Ledger with a true cumulative running balance per account.
-- The window sum is computed over ALL of the account's visible transactions,
-- so date/search filters applied by the client never distort the balance.
create view public.transactions_with_balance
  with (security_invoker = true) as
select
  t.id,
  t.account_id,
  t.amount_cents,
  t.note,
  t.occurred_at,
  t.created_by,
  t.created_by_name,
  t.created_at,
  sum(t.amount_cents) over (
    partition by t.account_id
    order by t.occurred_at, t.created_at, t.id
    rows between unbounded preceding and current row
  ) as running_balance_cents
from public.transactions t;

-- Current balance + activity summary per account.
create view public.account_balances
  with (security_invoker = true) as
select
  a.id                              as account_id,
  a.household_id,
  a.kid_user_id,
  a.name,
  coalesce(sum(t.amount_cents), 0)  as balance_cents,
  count(t.id)                       as transaction_count,
  max(t.occurred_at)                as last_activity_at
from public.accounts a
left join public.transactions t on t.account_id = a.id
group by a.id;

-- ---------------------------------------------------------------------
-- RPCs for signup / invite flows (SECURITY DEFINER)
-- ---------------------------------------------------------------------

-- Called right after a parent signs up: creates their household + membership.
create or replace function public.setup_parent_account(p_household_name text, p_display_name text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_household_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;
  if exists (select 1 from public.household_members where user_id = auth.uid()) then
    raise exception 'User already belongs to a household';
  end if;
  insert into public.households (name, created_by)
    values (p_household_name, auth.uid())
    returning id into v_household_id;
  insert into public.household_members (household_id, user_id, role, display_name)
    values (v_household_id, auth.uid(), 'parent', p_display_name);
  return v_household_id;
end $$;

-- Read an invite by token (so the join page can show who invited you).
create or replace function public.get_invite(p_token uuid)
returns table (household_name text, role text, display_name text, valid boolean)
language sql stable security definer set search_path = public as $$
  select h.name, i.role, i.display_name,
         (i.accepted_at is null and i.expires_at > now()) as valid
  from public.invites i
  join public.households h on h.id = i.household_id
  where i.token = p_token;
$$;

-- Accept an invite: attach the current user to the household as a co-parent.
create or replace function public.redeem_invite(p_token uuid, p_display_name text default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_invite public.invites%rowtype;
begin
  if auth.uid() is null then raise exception 'Not authenticated'; end if;
  select * into v_invite from public.invites where token = p_token for update;
  if not found then raise exception 'Invalid invite'; end if;
  if v_invite.accepted_at is not null then raise exception 'Invite already used'; end if;
  if v_invite.expires_at < now() then raise exception 'Invite expired'; end if;
  if exists (select 1 from public.household_members where user_id = auth.uid()) then
    raise exception 'You already belong to a household';
  end if;
  insert into public.household_members (household_id, user_id, role, display_name)
    values (v_invite.household_id, auth.uid(), v_invite.role,
            coalesce(p_display_name, v_invite.display_name));
  update public.invites
    set accepted_at = now(), accepted_by = auth.uid()
    where id = v_invite.id;
  return v_invite.household_id;
end $$;

-- ---------------------------------------------------------------------
-- Grants (RLS still governs row visibility)
-- ---------------------------------------------------------------------
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant select on all tables in schema public to anon;
grant execute on all functions in schema public to anon, authenticated;
