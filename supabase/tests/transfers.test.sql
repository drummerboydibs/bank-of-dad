-- Transfers between one kid's accounts (#23).
begin;
-- Check deferred constraints at the end of each statement, so a test can
-- catch them (they would otherwise wait for a COMMIT that never comes).
set constraints all immediate;

select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note)
values (tests.spending(), 1000, 'Allowance');

select public.transfer_funds(tests.spending(), tests.savings(), 400, 'Bike fund') as transfer_id \gset

select tests.eq((select count(*) from public.transactions where transfer_id = :'transfer_id'),
                2::bigint, 'a transfer is two linked rows');
select tests.eq((select balance_cents from public.account_balances where account_id = tests.spending()),
                600::numeric, 'the money leaves the source account');
select tests.eq((select balance_cents from public.account_balances where account_id = tests.savings()),
                400::numeric, 'and arrives in the destination');
select tests.eq((select transfer_account_name from public.transactions_with_balance
                  where transfer_id = :'transfer_id' and amount_cents < 0),
                'Savings', 'each side names the other account');

-- The rules transfer_funds enforces.
select tests.fails($$select public.transfer_funds(tests.spending(), tests.savings(), 601)$$,
  'Not enough money in Spending. The most you can move is $6.00.', 'can''t move more than the balance');
select tests.fails($$select public.transfer_funds(tests.spending(), tests.savings(), 0)$$,
  'Enter an amount greater than $0.', 'can''t move $0');
select tests.fails($$select public.transfer_funds(tests.spending(), tests.spending(), 100)$$,
  'Pick two different accounts.', 'can''t move to the same account');
select tests.fails($$select public.transfer_funds(tests.spending(), tests.zed_cash(), 100)$$,
  'Account not found.', 'can''t move to another household''s account');
select tests.fails($$insert into public.transactions (account_id, amount_cents, transfer_id)
                     values (tests.spending(), -1, gen_random_uuid())$$,
  'Transfers must be created with transfer_funds().', 'can''t insert a transfer row directly');

select tests.sign_in(tests.kim());
select tests.fails($$select public.transfer_funds(tests.spending(), tests.savings(), 100)$$,
  'Only parents can move money.', 'a kid can''t move money');

-- Editing one side keeps the other in step.
select tests.sign_in(tests.dad());
update public.transactions set amount_cents = -300, note = 'Bike', occurred_at = '2026-11-01 12:00'
 where transfer_id = :'transfer_id' and amount_cents < 0;
select tests.eq((select amount_cents from public.transactions where transfer_id = :'transfer_id' and amount_cents > 0),
                300::bigint, 'an amount change is mirrored');
select tests.eq((select note from public.transactions where transfer_id = :'transfer_id' and amount_cents > 0),
                'Bike', 'a note change is mirrored');
select tests.eq((select occurred_at from public.transactions where transfer_id = :'transfer_id' and amount_cents > 0),
                '2026-11-01 12:00'::timestamptz, 'a date change is mirrored');

select tests.fails($$update public.transactions set amount_cents = -1100
                     where transfer_id = '$$ || :'transfer_id' || $$' and amount_cents < 0$$,
  'Not enough money in Spending for that transfer.', 'raising a transfer past the balance is refused');
select tests.fails($$update public.transactions set amount_cents = 300
                     where transfer_id = '$$ || :'transfer_id' || $$' and amount_cents < 0$$,
  'A transfer can''t switch direction. Void it and make a new one.', 'a side can''t switch direction');
select tests.fails($$update public.transactions set account_id = tests.zed_cash()
                     where transfer_id = '$$ || :'transfer_id' || $$' and amount_cents < 0$$,
  'A transfer can''t be moved to another account. Void it and make a new one.',
  'a side can''t move to another account');

-- One statement that changes both sides differently (a bulk upsert through
-- the API) must not leave them out of step (review finding 1).
select id as src from public.transactions where transfer_id = :'transfer_id' and amount_cents < 0 \gset
select id as dst from public.transactions where transfer_id = :'transfer_id' and amount_cents > 0 \gset
select tests.fails(format($$
  insert into public.transactions (id, account_id, amount_cents)
  values (%L, tests.spending(), -100), (%L, tests.savings(), 900)
  on conflict (id) do update set amount_cents = excluded.amount_cents$$, :'src', :'dst'),
  'The two sides of a transfer must match%', 'a bulk upsert can''t split a transfer''s sides');
select tests.fails(format($$
  insert into public.transactions (id, account_id, amount_cents, note)
  values (%L, tests.spending(), -300, 'one'), (%L, tests.savings(), 300, 'two')
  on conflict (id) do update set note = excluded.note$$, :'src', :'dst'),
  'The two sides of a transfer must match%', 'a bulk upsert can''t give the sides different notes');
select tests.eq((select sum(amount_cents) from public.transactions where transfer_id = :'transfer_id'),
                0::numeric, 'the two sides still add up to zero');

-- Deleting one account keeps the other account's side and history.
reset role;
delete from public.accounts where id = tests.savings();
select tests.eq((select count(*) from public.transactions where transfer_id = :'transfer_id'),
                1::bigint, 'deleting an account keeps the other side');
select tests.sign_in(tests.mom());
select tests.eq((select transfer_account_name from public.transactions_with_balance where transfer_id = :'transfer_id'),
                null::text, 'the kept side shows no account name');
update public.transactions set note = 'Still editable' where transfer_id = :'transfer_id';
select tests.eq((select note from public.transactions where transfer_id = :'transfer_id'),
                'Still editable', 'the kept side can still be edited');

rollback;
