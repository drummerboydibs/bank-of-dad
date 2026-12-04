-- Who can see and change what, and the settings that keep it that way.
begin;

select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note) values
  (tests.spending(), 500, 'Kim money');
select tests.sign_in(tests.eve());
insert into public.transactions (account_id, amount_cents, note) values
  (tests.zed_cash(), 500, 'Zed money');

-- Reading.
select tests.sign_in(tests.kim());
select tests.eq((select count(*) from public.account_balances), 2::bigint,
                'a kid sees only their own accounts');
select tests.eq((select count(*) from public.transactions_with_balance where note = 'Zed money'), 0::bigint,
                'a kid can''t see another household''s entries');
select tests.sign_in(tests.eve());
select tests.eq((select count(*) from public.transactions_with_balance where note = 'Kim money'), 0::bigint,
                'a parent can''t see another household''s entries');
select tests.eq((select count(*) from public.account_balances where account_id = tests.spending()), 0::bigint,
                'a parent can''t see another household''s balances');

-- Writing.
select tests.fails($$insert into public.transactions (account_id, amount_cents) values (tests.spending(), 1)$$,
  'new row violates row-level security policy%', 'a parent can''t add to another household''s account');
select tests.sign_in(tests.kim());
select tests.fails($$insert into public.transactions (account_id, amount_cents) values (tests.spending(), 1)$$,
  'new row violates row-level security policy%', 'a kid can''t add money');
reset role;

-- Settings.
select tests.ok((select coalesce('security_invoker=true' = any(reloptions), false)
                   from pg_class where oid = 'public.account_balances'::regclass),
                'account_balances applies the caller''s RLS (security_invoker)');
select tests.ok((select coalesce('security_invoker=true' = any(reloptions), false)
                   from pg_class where oid = 'public.transactions_with_balance'::regclass),
                'transactions_with_balance applies the caller''s RLS (security_invoker)');
select tests.ok(not has_table_privilege('authenticated', 'public.transactions', 'DELETE'),
                'signed-in users have no DELETE on transactions');
select tests.ok(not has_function_privilege('anon',
                  'public.transfer_funds(uuid, uuid, bigint, text, timestamptz)', 'EXECUTE'),
                'anon can''t call transfer_funds');
select tests.eq((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname in ('public', 'app') and p.prosecdef
                    and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c
                                     where c like 'search_path=%')),
                0::bigint, 'every SECURITY DEFINER function pins its search_path');
select tests.eq((select array_agg(p.proname::text order by p.proname)
                   from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                  where n.nspname = 'app'
                    and p.proname in ('guard_voids', 'stamp_transaction_edit')
                    and p.proconfig @> array['search_path=""']),
                array['guard_voids', 'stamp_transaction_edit'],
                'the ledger''s SECURITY DEFINER triggers use an empty search_path');

-- Deleting a parent's login. Like created_by in the original schema, the
-- edit and void stamps reference auth.users with no ON DELETE action, so a
-- parent who has edited or voided entries can't be deleted out from under
-- them (review finding 2).
select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note) values
  (tests.spending(), 100, 'Edited by Dad'),
  (tests.spending(), 100, 'Voided by Dad');
select tests.sign_in(tests.dad());
update public.transactions set amount_cents = 200 where note = 'Edited by Dad';
update public.transactions set voided_at = now(), void_reason = 'Test' where note = 'Voided by Dad';
reset role;
select tests.fails($$delete from auth.users where id = tests.dad()$$,
  '%violates foreign key constraint%', 'a parent who edited or voided entries can''t be deleted');
select tests.eq((select array_agg(c.conname::text || ':' || c.confdeltype::text order by c.conname)
                   from pg_constraint c
                  where c.conrelid = 'public.transactions'::regclass and c.contype = 'f'
                    and c.confrelid = 'auth.users'::regclass),
                array['transactions_created_by_fkey:a', 'transactions_edited_by_fkey:a',
                      'transactions_voided_by_fkey:a'],
                'all three "who" columns use the same ON DELETE rule (no action)');

rollback;
