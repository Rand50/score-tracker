-- =============================================================================
-- TallyIt v29 - Self-serve account deletion (Option A: keep shared games, anonymize the seat)
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v28_pgcrypto_search_path.sql
-- (needs social, v20, v22, v24, v24.1, v25, v26, v27; v28 pgcrypto is not referenced
-- but is the prior file so apply order stays linear).
--
-- Rand's decisions (2026-11-28): keep shared games with the seat shown as 'Deleted player'
-- and user_id null; delete right away (no grace period, no confirmation email); transfer each
-- group to its longest-standing remaining member (earliest joined_at), delete it when nobody
-- else is in it; the admin account (public.is_admin()) cannot delete itself in-app.
--
-- 1. CASCADE FIX (load-bearing). games.created_by and groups.created_by were NOT NULL and
--    ON DELETE CASCADE from profiles, so removing an auth user wiped every game they saved
--    (including friends' History) and every group they created. Both become NULLABLE with
--    ON DELETE SET NULL. A game with created_by NULL is read-only (no creator can edit it);
--    linked players and group members keep reading it through can_view_game().
-- 2. public._v29_anonymize_user(uuid)   internal, SECURITY DEFINER, not callable by clients.
--    - games only this account is in (no other account as creator, participant, link, or
--      fellow member of the game's group) are DELETED;
--    - every other game keeps its rows and scores: their participant rows get user_id NULL and
--      display_name 'Deleted player'; games.payload players / members / partners / rosters
--      are rewritten the same way (ids stripped, names replaced); a winner label equal to their
--      name (or one entry of a comma tie) becomes 'Deleted player'; team labels are untouched;
--      created_by / edited_by NULL when it was them; their v24 links and claim tokens removed;
--    - groups they created move to the earliest-joined other member (role 'owner'), or are
--      deleted when they were alone; their memberships are removed;
--    - friendships, favorites, legacy score_history removed; game_requests keep the request
--      (admin backlog) with requester_id / requester_email NULL (also clears built notices);
--      community_variations keep the variation with author_id NULL, author_name 'Deleted player';
--      game_play_events keep the anonymous count with user_id NULL.
-- 3. trg_v29_profiles_anonymize (BEFORE DELETE on profiles) runs the same routine, so a delete
--    from the Supabase dashboard / auth.admin.deleteUser / SQL never cascades away other
--    people's data even if the RPC was skipped.
-- 4. RPCs (authenticated only; anon has no EXECUTE):
--      delete_my_account_prepare(p_confirm text) -> jsonb
--        {ok:true, deleted_games, anonymized_games, transferred_groups, deleted_groups, ...}
--        {ok:false, error:'not_signed_in'|'forbidden'|'invalid_confirmation'|'reauth_required', message}
--        Acts ONLY on auth.uid() (there is no user argument). Requires p_confirm = 'DELETE' and a
--        sign-in within 10 minutes: max(auth.users.last_sign_in_at, JWT amr[].timestamp).
--        Token iat is NOT used: refreshing a session resets iat without a real sign-in.
--        It does not remove the auth user; the delete-account Edge Function does that next with
--        the service role (supabase/functions/delete-account).
--      export_my_data() -> jsonb {ok:true, exported_at, profile, favorites, friendships, groups,
--        games[{..., participants[]}], game_requests, community_variations, play_events}
--        Only the caller's data; other people appear by display name only (no emails / ids).
--
-- DRY-RUN PLAN (Release & QA only; Backend never applies this):
--   0. Credentials from the environment only; never print or paste tokens.
--   1. Before counts: profiles, games, game_participants, game_participant_links,
--      participant_claims, friendships, groups, group_members, user_favorites, score_history,
--      game_requests, game_play_events, community_variations. Also:
--        select conrelid::regclass, conname, confdeltype from pg_constraint
--         where contype='f' and confrelid='public.profiles'::regclass
--           and conrelid in ('public.games'::regclass,'public.groups'::regclass);   -- expect 'c'
--        select table_name, is_nullable from information_schema.columns
--         where table_schema='public' and column_name='created_by' and table_name in ('games','groups');
--   2. BEGIN; \i supabase_v29_account_deletion.sql; re-run step 1 (confdeltype 'n', is_nullable YES,
--      every row count unchanged); check functions exist, prosecdef = true, and
--      has_function_privilege('anon','public.delete_my_account_prepare(text)','execute') = false,
--      has_function_privilege('authenticated','public._v29_anonymize_user(uuid)','execute') = false;
--      ROLLBACK; confirm counts and constraints are back to the step 1 values.
--   3. Apply in a transaction; COMMIT only if step 2 checks pass inside it. Re-check counts
--      (this file changes no rows). Apply once more to prove idempotency.
--   4. Smoke as anon: rpc delete_my_account_prepare -> permission denied (42501).
--      Smoke as the admin JWT: delete_my_account_prepare('DELETE') -> {ok:false, error:'forbidden'}.
--      Do NOT call it as a real player. The first real deletion is the QA test account via the
--      deployed Edge Function, after the UI ships.
--
-- ROLLBACK NOTES:
--   - Safe: drop function public.delete_my_account_prepare(text), public.export_my_data(),
--     public._v29_anonymize_user(uuid), public._v29_payload_anon(jsonb,text,text[],boolean),
--     public._v29_recent_sign_in(uuid), public._v29_profiles_before_delete();
--     drop trigger trg_v29_profiles_anonymize on public.profiles.
--   - Restoring games.created_by / groups.created_by to NOT NULL + ON DELETE CASCADE only works
--     while no row has created_by IS NULL. After any account deletion those rows exist and the
--     old constraint cannot come back without deleting other people's games. Do not revert it.
--   - A completed deletion cannot be undone (auth user, anonymized names, nulled emails,
--     deleted solo games and groups, removed friendships are gone).
-- =============================================================================

grant usage on schema public to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1. Cascade fix: creator columns become nullable, ON DELETE SET NULL
-- -----------------------------------------------------------------------------
alter table public.games  alter column created_by drop not null;
alter table public.groups alter column created_by drop not null;

do $$
declare
  r record;
  t text;
begin
  -- drop any creator FK to profiles that is not already SET NULL
  for r in
    select c.conname, c.conrelid::regclass::text as tbl
    from pg_constraint c
    where c.contype = 'f'
      and c.confrelid = 'public.profiles'::regclass
      and c.conrelid in ('public.games'::regclass, 'public.groups'::regclass)
      and c.conkey = array[(select a.attnum from pg_attribute a
                            where a.attrelid = c.conrelid and a.attname = 'created_by')]
      and c.confdeltype <> 'n'
  loop
    execute format('alter table %s drop constraint %I', r.tbl, r.conname);
  end loop;

  foreach t in array array['games', 'groups'] loop
    if not exists (
      select 1 from pg_constraint c
      where c.contype = 'f'
        and c.confrelid = 'public.profiles'::regclass
        and c.conrelid = ('public.' || t)::regclass
        and c.conkey = array[(select a.attnum from pg_attribute a
                              where a.attrelid = c.conrelid and a.attname = 'created_by')]
        and c.confdeltype = 'n'
    ) then
      execute format(
        'alter table public.%I add constraint %I foreign key (created_by) references public.profiles(id) on delete set null',
        t, t || '_created_by_fkey');
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- 2. Helpers
-- -----------------------------------------------------------------------------
-- Rewrites one payload for a departing user. Any object whose user_id / userId is the user, or
-- (for the creator's own copy) isSelf = true, or whose name matches one of p_keys while it has no
-- other account id and is not a team (no members / partners array), gets its ids stripped and
-- its name fields set to 'Deleted player'. Recurses through every object and array.
create or replace function public._v29_payload_anon(p_json jsonb, p_uid text, p_keys text[], p_is_creator boolean)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_out jsonb;
  v_k text;
  v_v jsonb;
  v_id text;
  v_name text;
  v_hit boolean := false;
begin
  if p_json is null then
    return null;
  end if;

  if jsonb_typeof(p_json) = 'array' then
    select coalesce(jsonb_agg(public._v29_payload_anon(e, p_uid, p_keys, p_is_creator) order by o), '[]'::jsonb)
      into v_out
      from jsonb_array_elements(p_json) with ordinality as x(e, o);
    return v_out;
  end if;

  if jsonb_typeof(p_json) <> 'object' then
    return p_json;
  end if;

  v_out := '{}'::jsonb;
  for v_k, v_v in select key, value from jsonb_each(p_json) loop
    v_out := v_out || jsonb_build_object(v_k, public._v29_payload_anon(v_v, p_uid, p_keys, p_is_creator));
  end loop;

  v_id := nullif(coalesce(p_json->>'user_id', p_json->>'userId', ''), '');
  v_name := coalesce(p_json->>'name', p_json->>'display_name', p_json->>'displayName');

  if v_id = p_uid then
    v_hit := true;
  elsif v_id is null
        and jsonb_typeof(p_json->'members') is distinct from 'array'
        and jsonb_typeof(p_json->'partners') is distinct from 'array' then
    if p_is_creator and (p_json->>'isSelf') = 'true' then
      v_hit := true;
    elsif v_name is not null and public._v24_name_key(v_name) = any(coalesce(p_keys, '{}'::text[])) then
      v_hit := true;
    end if;
  end if;

  if v_hit then
    v_out := v_out - 'user_id' - 'userId' - 'email';
    if v_out ? 'isSelf' then v_out := jsonb_set(v_out, '{isSelf}', 'false'::jsonb); end if;
    if v_out ? 'name' then v_out := jsonb_set(v_out, '{name}', to_jsonb('Deleted player'::text)); end if;
    if v_out ? 'display_name' then v_out := jsonb_set(v_out, '{display_name}', to_jsonb('Deleted player'::text)); end if;
    if v_out ? 'displayName' then v_out := jsonb_set(v_out, '{displayName}', to_jsonb('Deleted player'::text)); end if;
  end if;
  return v_out;
end;
$$;
revoke all on function public._v29_payload_anon(jsonb, text, text[], boolean) from public, anon, authenticated;

-- Signed in within the last 10 minutes? Uses the real sign-in time, not token iat.
create or replace function public._v29_recent_sign_in(p_uid uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_claims jsonb := coalesce(auth.jwt(), '{}'::jsonb);
  v_amr timestamptz;
  v_last timestamptz;
begin
  if jsonb_typeof(v_claims->'amr') = 'array' then
    select to_timestamp(max((e->>'timestamp')::double precision))
      into v_amr
      from jsonb_array_elements(v_claims->'amr') e
     where jsonb_typeof(e) = 'object' and (e->>'timestamp') ~ '^[0-9]+(\.[0-9]+)?$';
  end if;
  select u.last_sign_in_at into v_last from auth.users u where u.id = p_uid;
  return coalesce(greatest(v_amr, v_last), '-infinity'::timestamptz) >= now() - interval '10 minutes';
end;
$$;
revoke all on function public._v29_recent_sign_in(uuid) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- 3. The anonymize / remove routine (one transaction, for one user id)
-- -----------------------------------------------------------------------------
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
  delete from _v29_games;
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
       set user_id = null, display_name = 'Deleted player'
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

-- -----------------------------------------------------------------------------
-- 4. Safety net: any profile delete (auth user removal cascades here) anonymizes first
-- -----------------------------------------------------------------------------
create or replace function public._v29_profiles_before_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._v29_anonymize_user(old.id);
  return old;
end;
$$;
revoke all on function public._v29_profiles_before_delete() from public, anon, authenticated;

drop trigger if exists trg_v29_profiles_anonymize on public.profiles;
create trigger trg_v29_profiles_anonymize
  before delete on public.profiles
  for each row execute function public._v29_profiles_before_delete();

-- -----------------------------------------------------------------------------
-- 5. Client RPCs
-- -----------------------------------------------------------------------------
create or replace function public.delete_my_account_prepare(p_confirm text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_res jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if public.is_admin() then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'The admin account cannot be deleted in the app.');
  end if;
  if p_confirm is distinct from 'DELETE' then
    return jsonb_build_object('ok', false, 'error', 'invalid_confirmation', 'message', 'Type DELETE to confirm.');
  end if;
  if not public._v29_recent_sign_in(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'reauth_required', 'message', 'Sign in again, then retry within 10 minutes.');
  end if;

  v_res := public._v29_anonymize_user(v_uid);
  return v_res;
end;
$$;
revoke all on function public.delete_my_account_prepare(text) from public, anon;
grant execute on function public.delete_my_account_prepare(text) to authenticated;

create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_t text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  v_t := v_uid::text;

  return jsonb_build_object(
    'ok', true,
    'format', 'tallyit-export-v1',
    'exported_at', now(),
    'profile', (
      select jsonb_build_object('id', p.id, 'display_name', p.display_name, 'email', p.email,
                                'friend_code', p.friend_code, 'created_at', p.created_at)
      from public.profiles p where p.id = v_uid),
    'favorites', coalesce((
      select jsonb_agg(f.game_key order by f.sort_order, f.created_at)
      from public.user_favorites f where f.user_id = v_uid), '[]'::jsonb),
    'friendships', coalesce((
      select jsonb_agg(jsonb_build_object(
               'friend_display_name', o.display_name,
               'status', fr.status,
               'direction', case when fr.requester_id = v_uid then 'sent' else 'received' end,
               'created_at', fr.created_at) order by fr.created_at)
      from public.friendships fr
      left join public.profiles o
        on o.id = case when fr.requester_id = v_uid then fr.addressee_id else fr.requester_id end
      where fr.requester_id = v_uid or fr.addressee_id = v_uid), '[]'::jsonb),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'name', g.name, 'role', gm.role, 'is_creator', g.created_by = v_uid,
               'joined_at', gm.joined_at, 'guest_names', g.guest_names,
               'members', (select jsonb_agg(p2.display_name order by m2.joined_at)
                           from public.group_members m2 join public.profiles p2 on p2.id = m2.user_id
                           where m2.group_id = g.id)) order by gm.joined_at)
      from public.group_members gm join public.groups g on g.id = gm.group_id
      where gm.user_id = v_uid), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'game_type', g.game_type, 'version', g.version, 'target', g.target,
               'winner', g.winner, 'started_at', g.started_at, 'ended_at', g.ended_at,
               'created_at', g.created_at, 'edited_at', g.edited_at,
               'is_creator', g.created_by = v_uid, 'payload', g.payload,
               'participants', (select coalesce(jsonb_agg(jsonb_build_object(
                                  'display_name', gp.display_name, 'score', gp.score,
                                  'is_winner', gp.is_winner, 'seat_order', gp.seat_order,
                                  'is_me', gp.user_id = v_uid) order by gp.seat_order), '[]'::jsonb)
                                from public.game_participants gp where gp.game_id = g.id)
             ) order by g.ended_at desc)
      from public.games g
      where g.created_by = v_uid
         or exists (select 1 from public.game_participants gp where gp.game_id = g.id and gp.user_id = v_uid)
         or exists (select 1 from public.game_participant_links l where l.game_id = g.id and l.user_id = v_uid)),
      '[]'::jsonb),
    'game_requests', coalesce((
      select jsonb_agg(jsonb_build_object('game_name', r.game_name, 'website_url', r.website_url,
                                          'status', r.status, 'created_at', r.created_at) order by r.created_at)
      from public.game_requests r where r.requester_id = v_uid), '[]'::jsonb),
    'community_variations', coalesce((
      select jsonb_agg(jsonb_build_object('game_key', cv.game_key, 'name', cv.name, 'tagline', cv.tagline,
                                          'differences', cv.differences, 'created_at', cv.created_at) order by cv.created_at)
      from public.community_variations cv where cv.author_id = v_uid), '[]'::jsonb),
    'play_events', coalesce((
      select jsonb_agg(jsonb_build_object('game_key', e.game_key, 'variation_key', e.variation_key,
                                          'player_count', e.player_count, 'created_at', e.created_at) order by e.created_at)
      from public.game_play_events e where e.user_id = v_uid), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;
