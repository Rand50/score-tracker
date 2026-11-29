-- =============================================================================
-- TallyIt v28 - Qualify pgcrypto calls so create_participant_claim works on live
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v27_test_account_exclusion.sql
-- (needs social, v20, v22, v24; later files are not referenced but this stays
-- numbered after v27 so it can be applied on live, where v27 is already in).
--
-- LIVE BUG: public.create_participant_claim (from supabase_v24_player_linking.sql)
-- is SECURITY DEFINER with search_path=public and calls unqualified
-- gen_random_bytes(18). On Supabase, the pgcrypto extension lives in schema
-- extensions, not public, so creating a guest claim link fails with
-- "function gen_random_bytes(integer) does not exist".
--
-- This file redefines that function identically, except the token is generated
-- with extensions.gen_random_bytes(18). search_path stays public (preferred
-- over widening it). Grants are unchanged: authenticated EXECUTE, no anon.
--
-- Audit of v1..v27 (repo files: supabase_social_migration.sql, v20, v22, v24,
-- v24.1, v25, v26, v27): the only pgcrypto call in a function body is
-- this gen_random_bytes in create_participant_claim. No digest / crypt /
-- gen_salt / hmac / encode(digest(...)) calls. gen_random_uuid() is core in
-- PG13+ / this project's PG17 and is left alone. The original v24 file is not
-- rewritten: live already applied it.
--
-- DRY-RUN PLAN (Release & QA only; Backend never applies this):
--   0. Credentials from the environment only; never print or paste tokens.
--   1. Before:
--        select count(*) from public.participant_claims;
--        select n.nspname as pgcrypto_schema
--          from pg_extension e join pg_namespace n on n.oid = e.extnamespace
--         where e.extname = 'pgcrypto';          -- expect 'extensions'
--        select pg_get_functiondef('public.create_participant_claim(uuid,text)'::regprocedure);
--          -- expect unqualified gen_random_bytes and search_path=public
--        select p.prosecdef,
--               p.proconfig,
--               has_function_privilege('authenticated', p.oid, 'execute') as authed,
--               has_function_privilege('anon', p.oid, 'execute') as anon
--          from pg_proc p
--         where p.proname = 'create_participant_claim'
--           and p.pronamespace = 'public'::regnamespace;
--   2. BEGIN; \i supabase_v28_pgcrypto_search_path.sql;
--      Re-run step 1: claim row count unchanged; pgcrypto still in extensions;
--      function body contains extensions.gen_random_bytes and not an
--      unqualified gen_random_bytes(; proconfig still search_path=public;
--      prosecdef true; authenticated EXECUTE true; anon EXECUTE false.
--      ROLLBACK; confirm the function body is back to the step 1 text and
--      counts are unchanged.
--   3. Apply in a transaction; COMMIT only if step 2 checks pass inside it.
--      Re-check the body and grants. Apply once more to prove idempotency
--      (definition unchanged, no new rows).
--   4. Smoke (optional, throwaway game): as a non-admin creator, call
--      create_participant_claim for an unlinked guest seat; expect {ok:true,
--      token, url}. Revoke or leave the token; do not use a real player's game.
--      As anon: execute should be 42501.
--
-- ROLLBACK NOTES:
--   Re-define public.create_participant_claim from the body in
--   supabase_v24_player_linking.sql (unqualified gen_random_bytes) and
--   re-apply its revoke/grant lines. That restores the live bug and should
--   only be done if this qualification itself is wrong.
--   This file changes no tables and rewrites no rows; existing claim tokens
--   stay valid. There is nothing destructive to undo.
-- =============================================================================

create or replace function public.create_participant_claim(
  p_game_id uuid,
  p_participant text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_creator uuid;
  v_key text;
  v_name text;
  v_claim public.participant_claims%rowtype;
  v_token text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_signed_in', 'error', 'Sign in to share a claim link.');
  end if;

  select g.created_by into v_creator from public.games g where g.id = p_game_id;
  if v_creator is null then
    return jsonb_build_object('ok', false, 'code', 'game_not_found', 'error', 'Game not found.');
  end if;
  if v_creator <> v_uid then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'error', 'Only the person who recorded this game can share claim links.');
  end if;

  v_key := public._v24_resolve_participant(p_game_id, p_participant);
  select gp.display_name into v_name
  from public.game_participants gp
  where gp.game_id = p_game_id and public._v24_name_key(gp.display_name) = v_key
  order by gp.seat_order limit 1;
  if v_name is null then
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'Pick a player from this game.');
  end if;
  if exists (
    select 1 from public.game_participants gp
    where gp.game_id = p_game_id and public._v24_name_key(gp.display_name) = v_key and gp.user_id is not null
  ) then
    return jsonb_build_object('ok', false, 'code', 'already_linked', 'error', 'That player is already linked to an account.');
  end if;

  -- Reuse an open claim for the same seat so re-sharing gives the same link
  select * into v_claim
  from public.participant_claims c
  where c.game_id = p_game_id and c.name_key = v_key
    and c.claimed_at is null and c.revoked_at is null and c.expires_at > now()
  order by c.created_at desc
  limit 1;

  if not found then
    v_token := rtrim(translate(encode(extensions.gen_random_bytes(18), 'base64'), '+/', '-_'), '=');
    insert into public.participant_claims (token, game_id, name_key, participant_name, created_by)
    values (v_token, p_game_id, v_key, v_name, v_uid)
    returning * into v_claim;
  end if;

  return jsonb_build_object(
    'ok', true,
    'token', v_claim.token,
    'url', 'https://tallyit.fun/?claim=' || v_claim.token,
    'participant_name', v_claim.participant_name,
    'expires_at', v_claim.expires_at
  );
end;
$$;

revoke all on function public.create_participant_claim(uuid, text) from public;
grant execute on function public.create_participant_claim(uuid, text) to authenticated;
