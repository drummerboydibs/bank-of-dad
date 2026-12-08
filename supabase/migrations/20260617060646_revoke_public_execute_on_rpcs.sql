-- Copied from the live project's migration history (supabase_migrations.schema_migrations,
-- version 20260617060646). See 20260617060148_initial_schema.sql for why it's checked in.

-- Remove the implicit PUBLIC EXECUTE so anon cannot call these RPCs.
-- The explicit grant to `authenticated` remains, so signed-in users still can.
revoke execute on function public.setup_parent_account(text, text) from public;
revoke execute on function public.get_invite(uuid)                 from public;
revoke execute on function public.redeem_invite(uuid, text)        from public;
