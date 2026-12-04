-- ============================================================================
-- Helpers for the SQL tests: sign in as a seeded person, and assertions that
-- print "ok - ..." or stop the test file with "not ok - ...".
-- ============================================================================

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;
-- For tests.row_is_locked. Kept out of public, which should hold only the app.
create extension if not exists dblink schema tests;
alter default privileges in schema tests grant execute on functions to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- The people and accounts that 02_seed.sql creates.
--   Household 1: Mom and Dad (parents), Kim (kid) with Spending and Savings.
--   Household 2: Eve (parent), Zed (kid) with one account.
-- ---------------------------------------------------------------------------
create function tests.mom()      returns uuid language sql immutable as $$ select '20000000-0000-0000-0000-000000000001'::uuid $$;
create function tests.dad()      returns uuid language sql immutable as $$ select '20000000-0000-0000-0000-000000000002'::uuid $$;
create function tests.kim()      returns uuid language sql immutable as $$ select '20000000-0000-0000-0000-000000000003'::uuid $$;
create function tests.eve()      returns uuid language sql immutable as $$ select '20000000-0000-0000-0000-000000000004'::uuid $$;
create function tests.zed()      returns uuid language sql immutable as $$ select '20000000-0000-0000-0000-000000000005'::uuid $$;
create function tests.spending() returns uuid language sql immutable as $$ select '30000000-0000-0000-0000-000000000001'::uuid $$;
create function tests.savings()  returns uuid language sql immutable as $$ select '30000000-0000-0000-0000-000000000002'::uuid $$;
create function tests.zed_cash() returns uuid language sql immutable as $$ select '30000000-0000-0000-0000-000000000003'::uuid $$;

-- ---------------------------------------------------------------------------
-- Act as a signed-in person for the rest of the transaction: the same JWT
-- claim PostgREST sets, and the `authenticated` role, so RLS and grants apply.
-- Use `reset role;` to go back to the superuser.
-- ---------------------------------------------------------------------------
create function tests.sign_in(p_user uuid) returns void
language plpgsql
as $$
begin
  perform set_config('request.jwt.claims',
                     json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end
$$;

-- ---------------------------------------------------------------------------
-- Assertions
-- ---------------------------------------------------------------------------
create function tests.ok(p_pass boolean, p_what text) returns void
language plpgsql
as $$
begin
  if p_pass is not true then
    raise exception 'not ok - %', p_what;
  end if;
  raise notice 'ok - %', p_what;
end
$$;

create function tests.eq(p_got anyelement, p_want anyelement, p_what text) returns void
language plpgsql
as $$
begin
  if p_got is distinct from p_want then
    raise exception 'not ok - %: got %, want %', p_what, coalesce(p_got::text, 'NULL'),
      coalesce(p_want::text, 'NULL');
  end if;
  raise notice 'ok - %', p_what;
end
$$;

-- Runs p_sql as the current role and passes if it fails with an error whose
-- message matches p_error (a LIKE pattern). Whatever p_sql did is undone.
create function tests.fails(p_sql text, p_error text, p_what text) returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlerrm like p_error then
      raise notice 'ok - %', p_what;
      return;
    end if;
    raise exception 'not ok - %: failed with "%", want "%"', p_what, sqlerrm, p_error;
  end;
  raise exception 'not ok - %: succeeded, want an error like "%"', p_what, p_error;
end
$$;

-- Runs p_sql (an UPDATE or DELETE) and returns how many rows it changed.
-- RLS turns a forbidden change into 0 rows rather than an error.
create function tests.rows_changed(p_sql text) returns bigint
language plpgsql
as $$
declare
  v_rows bigint;
begin
  execute p_sql;
  get diagnostics v_rows = row_count;
  return v_rows;
end
$$;

-- ---------------------------------------------------------------------------
-- A second connection (dblink, over the server's own Unix socket), for checks
-- that need another session or a real COMMIT. Call these as the superuser,
-- outside tests.sign_in.
-- ---------------------------------------------------------------------------
create function tests.self_dsn() returns text
language sql stable
as $$
  select format('dbname=%s port=%s host=%s user=%s',
                current_database(), current_setting('port'),
                split_part(current_setting('unix_socket_directories'), ',', 1),
                session_user)
$$;

-- Is a row locked by another transaction? Asks with FOR UPDATE NOWAIT.
create function tests.row_is_locked(p_table regclass, p_id uuid) returns boolean
language plpgsql
as $$
begin
  perform tests.dblink_connect('row_is_locked', tests.self_dsn());
  begin
    perform 1 from tests.dblink('row_is_locked',
      format('select 1 from %s where id = %L for update nowait', p_table, p_id)) as t(x int);
  exception when others then
    perform tests.dblink_disconnect('row_is_locked');
    if sqlerrm like '%could not obtain lock%' then
      return true;
    end if;
    raise;
  end;
  perform tests.dblink_disconnect('row_is_locked');
  return false;
end
$$;

-- Runs p_sql in a new session, signed in as p_user, as one transaction that
-- commits at the end (deferred constraints run then). Errors come back here.
create function tests.commit_as(p_user uuid, p_sql text) returns void
language plpgsql
as $$
begin
  perform tests.dblink_connect('commit_as', tests.self_dsn());
  begin
    perform tests.dblink_exec('commit_as', format(
      $sql$begin;
           select set_config('request.jwt.claims', %L, true);
           set local role authenticated;
           %s;
           commit;$sql$,
      json_build_object('sub', p_user, 'role', 'authenticated')::text, p_sql));
  exception when others then
    perform tests.dblink_disconnect('commit_as');
    raise;
  end;
  perform tests.dblink_disconnect('commit_as');
end
$$;
