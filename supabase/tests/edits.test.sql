-- Editing ledger entries and the "edited by" marker (#22).
begin;

select tests.sign_in(tests.mom());
insert into public.transactions (account_id, amount_cents, note)
values (tests.spending(), 500, 'Allowance');

select tests.eq((select created_by_name from public.transactions where note = 'Allowance'),
                'Mom', 'a new entry records who added it');
select tests.eq((select edited_at from public.transactions where note = 'Allowance'),
                null::timestamptz, 'a new entry is not marked edited');

-- Dad changes the amount.
select tests.sign_in(tests.dad());
update public.transactions set amount_cents = 700 where note = 'Allowance';
select tests.eq((select edited_by_name from public.transactions where note = 'Allowance'),
                'Dad', 'an edit is stamped with the editor''s name');
select tests.eq((select created_by_name from public.transactions where note = 'Allowance'),
                'Mom', 'an edit keeps the original author');

-- A client can't rewrite the author or the marker.
update public.transactions
   set created_by = tests.dad(), created_by_name = 'Dad', created_at = '2000-01-01',
       edited_by_name = 'Grandma', edited_at = '2000-01-01'
 where note = 'Allowance';
select tests.eq((select created_by_name from public.transactions where note = 'Allowance'),
                'Mom', 'the author name can''t be rewritten');
select tests.eq((select created_by from public.transactions where note = 'Allowance'),
                tests.mom(), 'the author id can''t be rewritten');
select tests.ok((select created_at > '2000-01-01' from public.transactions where note = 'Allowance'),
                'the created time can''t be rewritten');
select tests.eq((select edited_by_name from public.transactions where note = 'Allowance'),
                'Dad', 'the edit marker can''t be forged');

-- Only parents of the account's household can edit.
select tests.sign_in(tests.kim());
select tests.eq(tests.rows_changed(
  $$update public.transactions set amount_cents = 1 where note = 'Allowance'$$),
  0::bigint, 'a kid can''t edit');
select tests.sign_in(tests.eve());
select tests.eq(tests.rows_changed(
  $$update public.transactions set amount_cents = 1 where note = 'Allowance'$$),
  0::bigint, 'a parent from another household can''t edit');

-- Stamps can't be forged when adding an entry either (review finding 3).
select tests.sign_in(tests.mom());
insert into public.transactions
  (account_id, amount_cents, note, edited_at, edited_by, edited_by_name, created_at)
values
  (tests.spending(), 300, 'Forged edit', '2020-01-01', tests.dad(), 'Dad', '2000-01-01');
select tests.eq((select edited_by_name from public.transactions where note = 'Forged edit'),
                null::text, 'a new entry can''t claim "edited by"');
select tests.eq((select edited_by from public.transactions where note = 'Forged edit'),
                null::uuid, 'a new entry can''t claim an editor id');
select tests.ok((select created_at > '2000-01-01' from public.transactions where note = 'Forged edit'),
                'a new entry can''t backdate its created time');

rollback;
