-- ============================================================================
-- People and accounts shared by every test (committed once; each test file
-- adds its own ledger entries inside a transaction it rolls back).
-- Ids come from the tests.* functions in 01_helpers.sql.
-- ============================================================================

insert into auth.users (id, email) values
  (tests.mom(), 'mom@example.test'),
  (tests.dad(), 'dad@example.test'),
  (tests.kim(), 'kim@example.test'),
  (tests.eve(), 'eve@example.test'),
  (tests.zed(), 'zed@example.test');

insert into public.households (id, name) values
  ('10000000-0000-0000-0000-000000000001', 'Household 1'),
  ('10000000-0000-0000-0000-000000000002', 'Household 2');

insert into public.household_members (household_id, user_id, role, display_name, username) values
  ('10000000-0000-0000-0000-000000000001', tests.mom(), 'parent', 'Mom', null),
  ('10000000-0000-0000-0000-000000000001', tests.dad(), 'parent', 'Dad', null),
  ('10000000-0000-0000-0000-000000000001', tests.kim(), 'kid',    'Kim', 'kim'),
  ('10000000-0000-0000-0000-000000000002', tests.eve(), 'parent', 'Eve', null),
  ('10000000-0000-0000-0000-000000000002', tests.zed(), 'kid',    'Zed', 'zed');

insert into public.accounts (id, household_id, kid_user_id, name) values
  (tests.spending(), '10000000-0000-0000-0000-000000000001', tests.kim(), 'Spending'),
  (tests.savings(),  '10000000-0000-0000-0000-000000000001', tests.kim(), 'Savings'),
  (tests.zed_cash(), '10000000-0000-0000-0000-000000000002', tests.zed(), 'Cash');
