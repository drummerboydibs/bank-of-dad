-- Voiding ledger entries, with a reason, instead of deleting them.
begin;
set constraints all immediate;

select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note) values
  (tests.spending(), 1000, 'Allowance'),
  (tests.spending(), 1000, 'Allowance twice');

-- A void needs a reason.
select tests.fails($$update public.transactions set voided_at = now() where note = 'Allowance twice'$$,
  'Give a reason for voiding this entry.', 'a void without a reason is refused');
select tests.fails($$update public.transactions set voided_at = now(), void_reason = '   '
                     where note = 'Allowance twice'$$,
  'Give a reason for voiding this entry.', 'a reason of only spaces is refused');
select tests.fails($$update public.transactions set voided_at = now(), void_reason = E'\n\t'
                     where note = 'Allowance twice'$$,
  'Give a reason for voiding this entry.', 'a reason of only newlines and tabs is refused');
select tests.fails($$update public.transactions set voided_at = now(), void_reason = repeat('x', 281)
                     where note = 'Allowance twice'$$,
  'Keep the reason to 280 characters or fewer.', 'a reason over 280 characters is refused');
select tests.fails($$update public.transactions set voided_at = now(), void_reason = 'Oops', amount_cents = 5
                     where note = 'Allowance twice'$$,
  'Void an entry on its own, without other changes.', 'a void can''t also change the entry');

update public.transactions set void_reason = 'Not voided' where note = 'Allowance twice';
select tests.eq((select void_reason from public.transactions where note = 'Allowance twice'),
                null::text, 'a reason without a void is dropped');

-- Only parents can void.
select tests.sign_in(tests.kim());
select tests.eq(tests.rows_changed(
  $$update public.transactions set voided_at = now(), void_reason = 'Kid' where note = 'Allowance twice'$$),
  0::bigint, 'a kid can''t void');

-- Dad voids it. The database stamps who and when, and trims the reason.
select tests.sign_in(tests.dad());
update public.transactions
   set voided_at = '2000-01-01', voided_by = tests.mom(), voided_by_name = 'Mom',
       void_reason = E'  Entered twice\n'
 where note = 'Allowance twice';
select tests.eq((select voided_by_name from public.transactions where note = 'Allowance twice'),
                'Dad', 'a void is stamped with the parent''s name');
select tests.eq((select voided_by from public.transactions where note = 'Allowance twice'),
                tests.dad(), 'a void is stamped with the parent''s id');
select tests.ok((select voided_at > '2000-01-01' from public.transactions where note = 'Allowance twice'),
                'a void uses the server''s clock');
select tests.eq((select void_reason from public.transactions where note = 'Allowance twice'),
                'Entered twice', 'the reason is trimmed');
select tests.eq((select edited_at from public.transactions where note = 'Allowance twice'),
                null::timestamptz, 'a void isn''t marked as an edit');

-- A voided entry is frozen, and the API can't delete it.
select tests.fails($$update public.transactions set note = 'Changed' where note = 'Allowance twice'$$,
  'This entry was voided, so it can''t be changed.', 'a voided entry can''t be edited');
select tests.fails($$update public.transactions set voided_at = null where note = 'Allowance twice'$$,
  'This entry was voided, so it can''t be changed.', 'a voided entry can''t be un-voided');
select tests.fails($$delete from public.transactions where note = 'Allowance twice'$$,
  'permission denied for table transactions', 'entries can''t be deleted');

-- Balances leave voided entries out.
select tests.eq((select balance_cents from public.account_balances where account_id = tests.spending()),
                1000::numeric, 'the balance skips the voided entry');
select tests.eq((select running_balance_cents from public.transactions_with_balance where note = 'Allowance'),
                1000::numeric, 'the running balance skips the voided entry');
select tests.eq((select void_reason from public.transactions_with_balance where note = 'Allowance twice'),
                'Entered twice', 'the ledger view shows the reason');
select tests.fails($$select public.transfer_funds(tests.spending(), tests.savings(), 1001)$$,
  'Not enough money in Spending.%', 'transfer_funds doesn''t count voided money');

-- Voiding one side of a transfer voids both, with the same reason.
select public.transfer_funds(tests.spending(), tests.savings(), 600, 'Bike fund') as transfer_id \gset
update public.transactions set voided_at = now(), void_reason = 'Wrong account'
 where transfer_id = :'transfer_id' and amount_cents > 0;
select tests.eq((select count(*) from public.transactions
                  where transfer_id = :'transfer_id' and voided_at is not null and void_reason = 'Wrong account'),
                2::bigint, 'voiding one side of a transfer voids both');

-- Voiding can leave a balance below $0; the app shows it in red. Spend the
-- Allowance, then void it.
insert into public.transactions (account_id, amount_cents, note) values (tests.spending(), -700, 'Candy');
update public.transactions set voided_at = now(), void_reason = 'Test' where note = 'Allowance';
select tests.eq((select balance_cents from public.account_balances where account_id = tests.spending()),
                -700::numeric, 'a void may leave a negative balance');

-- A new entry can't arrive already voided (review finding 3).
insert into public.transactions (account_id, amount_cents, note, voided_at, voided_by, voided_by_name, void_reason)
values (tests.spending(), 300, 'Forged void', now(), tests.mom(), 'Mom', 'Mom said so');
select tests.eq((select voided_at from public.transactions where note = 'Forged void'),
                null::timestamptz, 'a new entry can''t arrive voided');
select tests.eq((select voided_by_name from public.transactions where note = 'Forged void'),
                null::text, 'a new entry can''t claim "voided by"');
select tests.eq((select void_reason from public.transactions where note = 'Forged void'),
                null::text, 'a new entry can''t carry a void reason');

-- The CHECK constraint holds even if the trigger is bypassed.
reset role;
alter table public.transactions disable trigger trg_guard_voids;
select tests.fails($$update public.transactions set voided_at = now(), void_reason = null where note = 'Forged void'$$,
  '%transactions_void_reason_check%', 'the constraint refuses a void without a reason');
select tests.fails($$update public.transactions set void_reason = 'Reason, no void' where note = 'Forged void'$$,
  '%transactions_void_reason_check%', 'the constraint refuses a reason without a void');
select tests.fails($$update public.transactions set voided_at = now(), void_reason = E' \n ' where note = 'Forged void'$$,
  '%transactions_void_reason_check%', 'the constraint refuses a whitespace-only reason');
alter table public.transactions enable trigger trg_guard_voids;

rollback;
