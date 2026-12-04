#!/usr/bin/env bash
# ============================================================================
# Builds a fresh database from supabase/migrations and runs the SQL tests.
#
#   npm run test:db
#
# Connects with the standard libpq variables (PGHOST, PGPORT, PGUSER,
# PGPASSWORD). The user must be a superuser, because the Supabase stand-in
# creates roles and the auth schema. The database $TEST_DB (default
# bank_of_dad_test) is dropped and recreated on every run; nothing else is
# touched. Never point this at the live project.
#
# Each *.test.sql file runs on its own; a file stops at its first failed
# check. The script exits non-zero if any file failed.
# ============================================================================
set -euo pipefail

cd "$(dirname "$0")/../.."
db="${TEST_DB:-bank_of_dad_test}"
psql_run() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

psql_run -d postgres \
  -c "drop database if exists \"$db\" with (force)" \
  -c "create database \"$db\""

echo "Building $db from supabase/migrations"
psql_run -d "$db" -f supabase/tests/setup/00_supabase_stub.sql
for migration in supabase/migrations/*.sql; do
  if ! psql_run -d "$db" -f "$migration" > /dev/null; then
    echo "Migration failed: $migration"
    exit 1
  fi
done
psql_run -d "$db" -f supabase/tests/setup/01_helpers.sql \
  -f supabase/tests/setup/02_seed.sql

failed=0
for test_file in supabase/tests/*.test.sql; do
  if output=$(psql_run -d "$db" -f "$test_file" 2>&1); then
    checks=$(grep -c 'ok - ' <<< "$output" || true)
    echo "PASS $test_file ($checks checks)"
  else
    failed=1
    echo "FAIL $test_file"
    grep -E 'ok - |ERROR|DETAIL|CONTEXT' <<< "$output" | sed 's/^psql:[^ ]* //; s/^/    /'
  fi
  # A file that stopped early may have left committed rows behind.
  psql_run -d "$db" -c "delete from public.transactions" > /dev/null
done

exit "$failed"
