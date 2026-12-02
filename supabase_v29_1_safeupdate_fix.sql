-- =============================================================================
-- TallyIt v29.1 - safeupdate fix for account deletion (live bug: delete-account -> 500 prepare_failed)
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v29_account_deletion.sql (v29 is live; main 590d0ba).
-- Numbering: named v29_1 so it sorts right after v29 and does not collide with the unshipped
-- supabase_v30_game_notes.sql on backend/v30-game-notes.
--
-- BUG. PostgREST's authenticator role loads the pg-safeupdate extension, which rejects any
-- DELETE or UPDATE with no WHERE clause (SQLSTATE 21000, "DELETE requires a WHERE clause"),
-- including inside SECURITY DEFINER functions and on temp tables. public._v29_anonymize_user
-- runs `delete from _v29_games;` (temp table, line 272 of the v29 file), so
-- delete_my_account_prepare failed with 21000 for every real caller. The Supabase SQL console
-- does not load safeupdate, which is why console runs and the local PG17 tests passed.
--
-- FIX. Only one change, in public._v29_anonymize_user: `delete from _v29_games;` becomes
-- `delete from _v29_games where true;`. The rest of the body is copied from the v29 file
-- unchanged. SECURITY DEFINER, search_path = public and the revoke are identical to v29.
-- Audit of every other function body in supabase_*.sql on main, backend/v28-readonly-owner
-- and backend/v30-game-notes found no other unqualified DELETE/UPDATE (tests/safeupdate_scan.js).
-- This file changes no rows and no schema.
--
-- DRY-RUN / VERIFY (see docs/briefs/v29-1-safeupdate-fix.md). The SQL console does not load
-- safeupdate, so BEGIN ... ROLLBACK there proves only that the file compiles. Real proof:
--   1. BEGIN; \i this file; check pg_get_functiondef('public._v29_anonymize_user(uuid)'::regprocedure)
--      contains 'delete from _v29_games where true', prosecdef = true, proconfig has search_path=public,
--      authenticated has no EXECUTE; ROLLBACK.
--   2. Apply (COMMIT), apply again (identical, no errors).
--   3. Through PostgREST (authenticator role, safeupdate loaded): the throwaway user
--      189c8dec-b3a4-49fa-8706-5ed51ff04062 calls the delete-account function.
--
-- ROLLBACK NOTES: re-create public._v29_anonymize_user from supabase_v29_account_deletion.sql
-- (lines 243-386 on main 590d0ba), i.e. re-apply the v29 file. That restores the broken
-- unqualified delete, so only do it if v29.1 itself misbehaves; deletion then fails with
-- prepare_failed again (nothing is deleted).
-- =============================================================================

create or replace function public._v29_anonymize_user(p_uid uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid_t text := p_uid::text;
  v_g record;
  v_keys text[];
  v_new_winner text;
  v_deleted_games int := 0;
  v_anon_games int := 0;
  v_seats int := 0;
  v_transferred int := 0;
  v_deleted_groups int := 0;
  v_n int;
  v_grp record;
  v_succ uuid;
  v_prev_edit text;
begin
  if p_uid is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input');
  end if;

  perform pg_advisory_xact_lock(hashtextextended('v29del' || v_uid_t, 0));

  -- every game this account touches
  create temp table if not exists _v29_games (id uuid primary key, solo boolean) on commit drop;
  delete from _v29_games where true;
  insert into _v29_games (id, solo)
  select g.id,
         not (
              (g.created_by is not null and g.created_by <> p_uid)
           or exists (select 1 from public.game_participants gp
                      where gp.game_id = g.id and gp.user_id is not null and gp.user_id <> p_uid)
           or exists (select 1 from public.game_participant_links l
                      where l.game_id = g.id and l.user_id <> p_uid)
           or (g.group_id is not null and exists (select 1 from public.group_members gm
                      where gm.group_id = g.group_id and gm.user_id <> p_uid))
         )
  from public.games g
  where g.created_by = p_uid
     or g.edited_by = p_uid
     or exists (select 1 from public.game_participants gp where gp.game_id = g.id and gp.user_id = p_uid)
     or exists (select 1 from public.game_participant_links l where l.game_id = g.id and l.user_id = p_uid)
     or position(v_uid_t in g.payload::text) > 0;

  -- a) games only they are in: delete (participants, links, claims cascade)
  delete from public.games g using _v29_games t where t.id = g.id and t.solo;
  get diagnostics v_deleted_games = row_count;

  -- b) shared games: keep rows and scores, anonymize the seat
  v_prev_edit := coalesce(current_setting('tallyit.v26_edit', true), '');
  perform set_config('tallyit.v26_edit', 'on', true);   -- let edited_by be cleared past the v26 guard

  for v_g in
    select g.id, g.created_by, g.winner, g.payload
    from public.games g join _v29_games t on t.id = g.id
    where not t.solo
  loop
    select coalesce(array_agg(distinct k) filter (where k is not null), '{}')
      into v_keys
      from (
        select public._v24_name_key(gp.display_name) as k
          from public.game_participants gp where gp.game_id = v_g.id and gp.user_id = p_uid
        union all
        select l.name_key from public.game_participant_links l where l.game_id = v_g.id and l.user_id = p_uid
      ) s;

    -- links first, so the v24 payload trigger cannot put the id back
    delete from public.game_participant_links where game_id = v_g.id and user_id = p_uid;

    update public.game_participants
       set user_id = null, display_name = 'Deleted player', deleted_at = now()
     where game_id = v_g.id and user_id = p_uid;
    get diagnostics v_n = row_count;
    v_seats := v_seats + v_n;

    v_new_winner := v_g.winner;
    if v_g.winner is not null and cardinality(v_keys) > 0 then
      select string_agg(case when public._v24_name_key(part) = any(v_keys) then 'Deleted player' else btrim(part) end, ', ' order by o)
        into v_new_winner
        from unnest(string_to_array(v_g.winner, ',')) with ordinality as w(part, o);
    end if;

    update public.games
       set payload = public._v29_payload_anon(v_g.payload, v_uid_t, v_keys, v_g.created_by = p_uid),
           winner = v_new_winner,
           created_by = case when created_by = p_uid then null else created_by end,
           edited_by = case when edited_by = p_uid then null else edited_by end
     where id = v_g.id;
    v_anon_games := v_anon_games + 1;
  end loop;

  update public.games set edited_by = null where edited_by = p_uid;
  perform set_config('tallyit.v26_edit', v_prev_edit, true);

  -- claim tokens they issued; claims they redeemed lose the pointer
  delete from public.participant_claims where created_by = p_uid;
  update public.participant_claims set claimed_by = null where claimed_by = p_uid;
  delete from public.game_participant_links where user_id = p_uid;
  update public.game_participant_links set linked_by = null where linked_by = p_uid;

  -- c) groups: transfer to the longest-standing other member, else delete
  for v_grp in select id from public.groups where created_by = p_uid loop
    select gm.user_id into v_succ
      from public.group_members gm
     where gm.group_id = v_grp.id and gm.user_id <> p_uid
     order by gm.joined_at asc, gm.user_id asc
     limit 1;
    if v_succ is null then
      delete from public.groups where id = v_grp.id;
      v_deleted_groups := v_deleted_groups + 1;
    else
      update public.groups set created_by = v_succ, updated_at = now() where id = v_grp.id;
      update public.group_members set role = 'owner' where group_id = v_grp.id and user_id = v_succ;
      v_transferred := v_transferred + 1;
    end if;
  end loop;
  delete from public.group_members where user_id = p_uid;

  -- d) the rest
  delete from public.friendships where requester_id = p_uid or addressee_id = p_uid;
  delete from public.user_favorites where user_id = p_uid;
  delete from public.score_history where user_id = p_uid;
  update public.game_requests
     set requester_id = null, requester_email = null, updated_at = now()
   where requester_id = p_uid;
  update public.community_variations
     set author_id = null, author_name = 'Deleted player'
   where author_id = p_uid;
  update public.game_play_events set user_id = null where user_id = p_uid;

  return jsonb_build_object(
    'ok', true,
    'deleted_games', v_deleted_games,
    'anonymized_games', v_anon_games,
    'anonymized_seats', v_seats,
    'transferred_groups', v_transferred,
    'deleted_groups', v_deleted_groups
  );
end;
$$;
revoke all on function public._v29_anonymize_user(uuid) from public, anon, authenticated;
