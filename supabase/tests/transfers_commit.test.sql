-- Transfer rules that only show up with a real COMMIT or a second session.
-- The setup is committed, so this file cleans up after itself.

begin;
select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note)
values (tests.spending(), 1000, 'commit test');
select public.transfer_funds(tests.spending(), tests.savings(), 200, 'commit test') as transfer_id \gset
commit;

select id as src from public.transactions where transfer_id = :'transfer_id' and amount_cents < 0 \gset
select id as dst from public.transactions where transfer_id = :'transfer_id' and amount_cents > 0 \gset

-- The sides check is deferred to COMMIT (review finding 1).
select tests.fails(format($$select tests.commit_as(tests.mom(), %L)$$, format(
  $q$insert into public.transactions (id, account_id, amount_cents)
     values (%L, %L, -100), (%L, %L, 900)
     on conflict (id) do update set amount_cents = excluded.amount_cents$q$,
  :'src', tests.spending(), :'dst', tests.savings())),
  '%The two sides of a transfer must match%', 'at COMMIT, a bulk upsert that splits a transfer is refused');

select tests.commit_as(tests.mom(), format(
  $q$update public.transactions set amount_cents = -250, note = 'commit test 2' where id = %L$q$, :'src'));
select tests.eq((select array_agg(amount_cents order by amount_cents)
                   from public.transactions where transfer_id = :'transfer_id'),
                array[-250, 250]::bigint[], 'an ordinary edit of one side still commits, mirrored');

-- Raising a transfer's amount locks the source account (review finding 4).
begin;
select tests.ok(not tests.row_is_locked('public.accounts', tests.spending()),
                'the account starts unlocked');
select tests.sign_in(tests.mom());
update public.transactions set amount_cents = -300 where id = :'src';
reset role;
select tests.ok(tests.row_is_locked('public.accounts', tests.spending()),
                'raising a transfer locks the source account until commit');
rollback;

-- Clean up as the superuser (app users can't delete).
delete from public.transactions where note like 'commit test%';
select tests.eq((select count(*) from public.transactions), 0::bigint, 'cleanup left no rows');
