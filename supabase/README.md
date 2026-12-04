# Supabase migrations

The live `bank-of-dad` project (ref `msxjsrfaciwfybbwyxhh`) was originally
provisioned through the Supabase MCP. Its first three migrations weren't kept
in the repo at the time; they are now checked in under their live version
numbers, copied from the project's `supabase_migrations.schema_migrations`
history, so this folder rebuilds the whole schema (the SQL tests depend on
that):

| version          | name                            |
| ---------------- | ------------------------------- |
| 20260617060148   | initial_schema                  |
| 20260617060533   | harden_security_definer_helpers |
| 20260617060646   | revoke_public_execute_on_rpcs   |

## Applied migrations for #2–#4

These back the three schema-changing enhancement issues and **have been applied**
to the live project (the live history also includes a follow-up
`restore_account_balances_security_invoker` migration, whose fix is folded into
the view definitions below):

| file                                    | issue | what it adds                                                        |
| --------------------------------------- | ----- | ------------------------------------------------------------------- |
| `20260617120000_kid_avatars_colors.sql` | #2    | `household_members.color` + `.avatar`, and a `set_member_appearance` RPC |
| `20260617120100_account_colors.sql`     | #3    | `accounts.color`; exposes it on the `account_balances` view         |
| `20260617120200_account_typing.sql`     | #4    | `accounts.account_type` + `.brand`; exposes them on the view        |

### Notes / review points

- **Apply in order.** `#4` recreates `account_balances` including the `color`
  column from `#3`, so `#3` must be applied first.
- **#2 uses an RPC, not a direct update.** `household_members` has only a SELECT
  RLS policy; all writes go through SECURITY DEFINER functions. The new
  `set_member_appearance(p_user_id, p_color, p_avatar)` updates only the two
  appearance columns and only within the caller's household. (#3/#4 need no RPC
  because `accounts` already has a parent-scoped UPDATE policy.)
- **Palette/brand values are app-owned.** `color` and `brand` are free text; the
  set of valid keys lives in the frontend. `account_type` is constrained by a DB
  CHECK because the UI branches on it.
- **`account_balances` must keep `security_invoker = true`.** `CREATE OR REPLACE
  VIEW` silently drops view options, so each recreation re-declares it.
  Without it the view runs as owner and bypasses RLS, leaking every household's
  balances — the Supabase security linter flags this as an ERROR.

### Already done

1. Types regenerated into `src/lib/database.types.ts`.
2. Frontend built: per-kid color/emoji on Family + KidDetail; account color and
   type/brand pickers on KidDetail.

## Applied migration for #22

| file                                       | issue | what it adds                                                                 |
| ------------------------------------------ | ----- | ---------------------------------------------------------------------------- |
| `20261128120000_transaction_edits.sql`     | #22   | `transactions.edited_at` / `.edited_by` / `.edited_by_name`, a `BEFORE UPDATE` trigger that stamps them, and the two display columns on `transactions_with_balance` |

- Editing and deleting use the existing parent-scoped `transactions_update` /
  `transactions_delete` RLS policies; no new policy was needed. (Deleting was
  later replaced by voiding; see `20261204120000_void_entries.sql` below.)
- RLS can't limit an UPDATE to certain columns, so `trg_stamp_transaction_edit`
  copies `created_by`, `created_by_name`, and `created_at` from the old row and
  sets the edit marker itself. A client can't rewrite the author or forge the
  marker.
- `transactions_with_balance` is recreated with `security_invoker = true`, for
  the same reason as `account_balances` above.

## Applied migration for #23

| file                            | issue | what it adds                                                                                     |
| ------------------------------- | ----- | ------------------------------------------------------------------------------------------------ |
| `20261128130000_transfers.sql`  | #23   | `transactions.transfer_id`, the `transfer_funds` RPC, two triggers that keep a transfer's rows in step, and `transfer_id` + `transfer_account_name` on `transactions_with_balance` |

The live history also has a follow-up, `transfers_keep_leg_on_account_delete`,
whose fix is folded into the file above.

- **Apply after #22's migration.** The view keeps the `edited_*` columns.
- **A transfer is two ordinary rows** sharing a `transfer_id`, so balances,
  running balances, and Reports work unchanged.
- **`transfer_funds` is `SECURITY INVOKER`.** Every read and write it makes
  goes through the existing RLS policies, on top of its own checks: the caller
  is a parent, the amount is above $0, the two accounts differ and belong to
  the same kid, and the amount is no more than the source balance. It locks
  both account rows (in id order, to avoid deadlocks), so two transfers out of
  one account can't both pass the balance check.
- **`trg_guard_transfer_legs`** (BEFORE INSERT/UPDATE) accepts a
  `transfer_id` only from inside `transfer_funds` (which sets a
  transaction-local `app.transfer_rpc` flag the REST API can't set), and stops
  a transfer row from changing its link, account, or direction.
- **`trg_sync_transfer_legs`** (AFTER UPDATE/DELETE) mirrors amount, date,
  and note onto the other row, deletes both rows together (voids both, since
  the void migration below), and refuses an edit
  that raises the amount past the source balance. It ignores its own mirrored
  write (`pg_trigger_depth() > 1`).
- **Deleting a whole account** keeps the other account's row. FK-cascade
  triggers fire at the caller's depth, so the sync trigger checks whether the
  row's account still exists rather than relying on depth.

## Applied migration for voiding entries

| file                               | issue     | what it adds                                                                                                        |
| ---------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------- |
| `20261204120000_void_entries.sql`  | #22 / #23 | `transactions.voided_at` / `.voided_by` / `.voided_by_name`, the `trg_guard_voids` trigger, no more DELETE, and balances that skip voided rows |

The live history also has a follow-up, `void_entries_transfer_messages`, which
changes two error messages in `app.guard_transfer_legs` from "Delete it…" to
"Void it…". It is folded into the file above.

- **Apply after #22's and #23's migrations.** It recreates functions and
  views from both.
- **A void is an ordinary UPDATE** that sets `voided_at`, so it goes through
  the existing parent-only `transactions_update` policy. No new policy.
- **`trg_guard_voids`** (BEFORE UPDATE, `SECURITY DEFINER` to read the
  parent's display name) refuses any change to a row that is already voided,
  refuses a void that also changes other fields, replaces the client's
  `voided_at` with `now()`, and sets `voided_by` / `voided_by_name` from the
  caller. It runs before `trg_stamp_transaction_edit` (same-kind triggers fire
  in name order), so a void doesn't count as an edit.
- **Hard deletes are gone for app users.** The `transactions_delete` policy is
  dropped and the DELETE privilege is revoked from `anon` and `authenticated`.
  Without the revoke, RLS alone would turn a delete into a silent no-op; with
  it, a delete is a clear "permission denied" error. Deleting a whole account
  or kid still removes their rows through the FK cascade, and `manage-kids`
  uses the service role, so neither is affected.
- **Transfers:** voiding one side voids the other (`trg_sync_transfer_legs`),
  and `transfer_funds` and the raise-the-amount check count only rows that
  aren't voided.
- **Views:** `account_balances` joins only rows that aren't voided.
  `transactions_with_balance` sums with `FILTER (WHERE voided_at IS NULL)`, so
  a voided row's running balance equals the balance just before it (the app
  hides it), and adds `voided_at` + `voided_by_name`. Both keep
  `security_invoker = true`.
- **Rollback-tested on the live database** before applying: void stamps the
  server time and the parent's name; a voided row refuses edits and un-voids;
  a void that also changes the amount is refused; a kid can't void; a delete
  is "permission denied"; voiding one transfer side voids both; balances and
  `transfer_funds` ignore voided rows; deleting an account still cascades.

## Applied migration for void reasons

| file                               | issue     | what it adds                                                                                                 |
| ---------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| `20261204130000_void_reasons.sql`  | #22 / #23 | `transactions.void_reason`, required on every void, copied to a transfer's other side, and shown in the ledger view |

- **Apply after `20261204120000_void_entries.sql`.**
- **`trg_guard_voids`** now trims the reason and refuses a void without one
  ("Give a reason for voiding this entry.") or with more than 280 characters.
  On a row that isn't voided it clears `void_reason`, so a reason can't be
  attached without a void.
- **`transactions_void_reason_check`** backs the trigger up: a row has a
  reason exactly when it is voided. It spells out `void_reason is not null`
  because a CHECK passes when its expression is NULL, and
  `char_length(NULL)` is NULL, not false. The first rollback test caught
  this.
- **`trg_sync_transfer_legs`** copies the reason when it voids the other side
  of a transfer.
- **`transactions_with_balance`** adds `void_reason` (still
  `security_invoker = true`).
- **Rollback-tested on the live database** before applying: no reason, a
  blank reason, and 281 characters are refused; a reason without a void is
  cleared; a void's reason is trimmed and shown in the view with the parent's
  name; both sides of a transfer get the reason; a kid can't void; and with
  the trigger turned off, the constraint alone refuses a void without a
  reason and a reason without a void.

## Applied migration for the code review of #24–#26

| file                                  | what it fixes |
| ------------------------------------- | ------------- |
| `20261204160000_ledger_integrity.sql` | six findings from an independent review, each with a SQL test |

1. **A transfer's two sides must match at COMMIT.** `trg_verify_transfer_pair`
   is a `DEFERRABLE INITIALLY DEFERRED` constraint trigger: when the
   transaction commits, both rows of each touched transfer must add up to
   zero and share date, note, and void state. Before this, one statement that
   changed both sides differently (a bulk upsert through the API) could leave
   them out of step, because each side's sync trigger mirrored its own value
   onto the other. Deferred, so it judges the final state after every mirror;
   named to sort after `trg_sync_transfer_legs` for when constraints are
   `IMMEDIATE`.
2. **`edited_by` / `voided_by` use the same `ON DELETE` rule as `created_by`**
   (no action). `SET NULL` fought the triggers: on a voided row the guard
   refused it, and on an edited row the edit stamp put the deleted id back,
   leaving a reference to a user who no longer exists. Deleting a parent's
   login was already refused while they had created entries; now the same
   holds for entries they edited or voided.
3. **No forged stamps on INSERT.** `trg_guard_voids` and
   `trg_stamp_transaction_edit` now also run `BEFORE INSERT`, clearing the
   void and edit columns and setting `created_at` to now.
4. **Raising a transfer's amount locks the source account** before the
   balance check, as `transfer_funds` does, so two changes at once can't both
   pass it.
5. **Void reasons are trimmed of every kind of whitespace** (`\s`), not just
   spaces (`btrim`), matching the app. The CHECK requires a non-blank reason.
6. **`search_path = ''`** on the SECURITY DEFINER ledger triggers, with every
   table named by schema.

Negative balances are allowed, by decision: voiding a deposit that was
already spent, or a withdrawal, can take an account below $0, and the app
shows that balance in red rather than refusing the void.

## SQL tests

`npm run test:db` (`supabase/tests/run.sh`) builds a fresh database from this
folder and runs every `supabase/tests/*.test.sql`:

- `setup/00_supabase_stub.sql` stands in for what Supabase provides before
  any migration: the `anon` / `authenticated` / `service_role` roles,
  `auth.users`, and `auth.uid()` (which reads the same `request.jwt.claims`
  setting PostgREST sets).
- `setup/01_helpers.sql` adds `tests.sign_in(user)` (sets the JWT claim and
  switches to the `authenticated` role, so RLS and grants apply), assertions
  (`tests.ok`, `tests.eq`, `tests.fails`), and second-connection helpers over
  `dblink` (`tests.row_is_locked`, `tests.commit_as`) for locking and
  commit-time checks.
- `setup/02_seed.sql` creates two households: Mom, Dad, and kid Kim (Spending
  and Savings), and Eve with kid Zed.

Each test file runs in a transaction it rolls back, except
`transfers_commit.test.sql`, which commits and cleans up. A file stops at its
first failed check. Every review finding above was written as a test first
and failed against the schema before `20261204160000_ledger_integrity.sql`.

Requirements: a Postgres 15+ server with the `dblink` extension (in the
standard `contrib` package) and a superuser login through the libpq variables
`PGHOST` / `PGPORT` / `PGUSER` / `PGPASSWORD`. CI uses `postgres:17`, the live
project's major version. The script drops and recreates only the
`bank_of_dad_test` database (override with `TEST_DB`).
