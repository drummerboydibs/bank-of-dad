-- Copied from the live project's migration history (supabase_migrations.schema_migrations,
-- version 20260617060533). See 20260617060148_initial_schema.sql for why it's checked in.

-- =====================================================================
-- Move internal RLS helpers into a private schema (not exposed via API),
-- and restrict the signup/invite RPCs to signed-in users only.
-- =====================================================================

create schema if not exists app;
grant usage on schema app to authenticated, anon;

-- Drop policies that depend on the public helper functions ---------------
drop policy households_select        on public.households;
drop policy households_update        on public.households;
drop policy members_select           on public.household_members;
drop policy accounts_select          on public.accounts;
drop policy accounts_insert          on public.accounts;
drop policy accounts_update          on public.accounts;
drop policy accounts_delete          on public.accounts;
drop policy transactions_select      on public.transactions;
drop policy transactions_insert      on public.transactions;
drop policy transactions_update      on public.transactions;
drop policy transactions_delete      on public.transactions;
drop policy invites_select           on public.invites;
drop policy invites_insert           on public.invites;
drop policy invites_delete           on public.invites;

-- Drop the trigger + old public helper functions ------------------------
drop trigger trg_set_transaction_actor on public.transactions;
drop function public.set_transaction_actor();
drop function public.current_household_id();
drop function public.is_parent();
drop function public.can_access_account(uuid);
drop function public.is_parent_of_account(uuid);

-- Recreate helpers in the private `app` schema --------------------------
create function app.current_household_id()
returns uuid language sql stable security definer set search_path = public as $$
  select household_id from public.household_members where user_id = auth.uid() limit 1;
$$;

create function app.is_parent()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.household_members
    where user_id = auth.uid() and role = 'parent'
  );
$$;

create function app.can_access_account(p_account_id uuid)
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

create function app.is_parent_of_account(p_account_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1
    from public.accounts a
    join public.household_members m
      on m.household_id = a.household_id and m.user_id = auth.uid()
    where a.id = p_account_id and m.role = 'parent'
  );
$$;

create function app.set_transaction_actor()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  select display_name into new.created_by_name
    from public.household_members where user_id = auth.uid();
  return new;
end $$;

-- Helpers must be executable by the query role for RLS to evaluate.
grant execute on function app.current_household_id()         to authenticated, anon;
grant execute on function app.is_parent()                    to authenticated, anon;
grant execute on function app.can_access_account(uuid)       to authenticated, anon;
grant execute on function app.is_parent_of_account(uuid)     to authenticated, anon;
-- Trigger function is invoked by the trigger, never called directly.
revoke execute on function app.set_transaction_actor()       from public, anon, authenticated;

-- Recreate the trigger using the app-schema function --------------------
create trigger trg_set_transaction_actor
  before insert on public.transactions
  for each row execute function app.set_transaction_actor();

-- Recreate all policies referencing app.* -------------------------------
create policy households_select on public.households
  for select using (id = app.current_household_id());
create policy households_update on public.households
  for update using (id = app.current_household_id() and app.is_parent())
  with check (id = app.current_household_id() and app.is_parent());

create policy members_select on public.household_members
  for select using (household_id = app.current_household_id());

create policy accounts_select on public.accounts
  for select using (
    household_id = app.current_household_id()
    and (app.is_parent() or kid_user_id = auth.uid())
  );
create policy accounts_insert on public.accounts
  for insert with check (app.is_parent() and household_id = app.current_household_id());
create policy accounts_update on public.accounts
  for update using (app.is_parent() and household_id = app.current_household_id())
  with check (app.is_parent() and household_id = app.current_household_id());
create policy accounts_delete on public.accounts
  for delete using (app.is_parent() and household_id = app.current_household_id());

create policy transactions_select on public.transactions
  for select using (app.can_access_account(account_id));
create policy transactions_insert on public.transactions
  for insert with check (app.is_parent_of_account(account_id));
create policy transactions_update on public.transactions
  for update using (app.is_parent_of_account(account_id))
  with check (app.is_parent_of_account(account_id));
create policy transactions_delete on public.transactions
  for delete using (app.is_parent_of_account(account_id));

create policy invites_select on public.invites
  for select using (app.is_parent() and household_id = app.current_household_id());
create policy invites_insert on public.invites
  for insert with check (
    app.is_parent() and household_id = app.current_household_id()
    and created_by = auth.uid()
  );
create policy invites_delete on public.invites
  for delete using (app.is_parent() and household_id = app.current_household_id());

-- Restrict the intentional RPCs to signed-in users (no anon) ------------
revoke execute on function public.setup_parent_account(text, text) from anon;
revoke execute on function public.get_invite(uuid)                 from anon;
revoke execute on function public.redeem_invite(uuid, text)        from anon;
