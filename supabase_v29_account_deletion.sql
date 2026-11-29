-- =============================================================================
-- TallyIt v29 - Self-serve account deletion (Option A: keep shared games, anonymize the seat)
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v28_pgcrypto_search_path.sql
-- (needs social, v20, v22, v24, v24.1, v25, v26, v27; v28 pgcrypto is not referenced
-- but is the prior file so apply order stays linear).
--
-- Rand's decisions (2026-11-28): keep shared games with the seat shown as 'Deleted player'
-- and user_id null, AND set game_participants.deleted_at = now() (a name-only marker is not
-- a lock: a living user or guest whose name_key is 'deleted player' could otherwise relink
-- or be blocked). Delete right away (no grace period, no confirmation email); transfer each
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
--    - every other game keeps its rows and scores: their participant rows get user_id NULL,
--      display_name 'Deleted player', and deleted_at = now(); games.payload players / members / partners / rosters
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
--   WARNING: Never re-apply supabase_v24_1_linked_games_sync.sql on its own after v29 has
--   been applied and any account has been deleted. Its one-time self-heal UPDATE could
--   refill user_id on a game_participants row that has deleted_at set. Normal linear
--   apply of v24.1 before v29 is fine.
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
--   - game_participants.deleted_at can be dropped only before any account has been deleted.
--     Clearing or dropping it after anonymize re-opens the v24 name_key relink hole.
--   - Redefined v24/v26 functions (listed at the bottom of this file) revert to their prior
--     bodies if those earlier files are re-applied; re-apply this file afterward.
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
-- 1b. Lock deleted seats with deleted_at (not the display name alone)
-- -----------------------------------------------------------------------------
-- timestamptz null, default null. A partial index on (game_id, id) where deleted_at is not
-- null makes "locked seats in this game" cheap for update_game_record / claim skips.
alter table public.game_participants
  add column if not exists deleted_at timestamptz;

create index if not exists game_participants_deleted_at_idx
  on public.game_participants (game_id, id)
  where deleted_at is not null;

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

-- =============================================================================
-- v29 additions: game_participants.deleted_at lock (Manager, 2026-11-28)
-- Redefines the v24/v26 paths that fill or rewrite a seat by name_key / user_id is null
-- so a living user or guest named 'Deleted player' cannot attach to, or be blocked by,
-- a deleted seat. create_participant_claim keeps the v28 extensions.gen_random_bytes call.
-- Functions redefined here:
--   public._v29_anonymize_user          (body above; sets deleted_at)
--   public._v26_game_json
--   public.update_game_record
--   public._v24_payload_with_links
--   public._v24_participant_apply_link
--   public._v24_apply_link
--   public._v24_resolve_participant
--   public.create_participant_claim
--   public.claim_game_participant
--   public.suggest_my_unlinked_games
--   public.claim_suggested_participant
-- link_game_participant is also redefined so a deleted-seat UUID returns seat_deleted.
-- get_game_detail is unchanged (returns _v26_game_json).
-- Error shape when an edit tries to change a locked seat:
--   {ok:false, error:'seat_deleted', message, participant_id}
-- =============================================================================

create or replace function public._v26_game_json(p_game_id uuid, p_uid uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  g public.games%rowtype;
  v_payload jsonb;
  v_players jsonb := '[]'::jsonb;
  v_parts jsonb;
  v_p jsonb; v_m jsonb; v_mout jsonb;
  v_name text; v_key text; v_uid uuid; v_via text; v_acct text; v_win boolean; v_score jsonb;
  v_row public.game_participants%rowtype;
  v_vkey text; v_vname text; v_cname text; v_ename text;
  v_wkeys text[];
  v_obj jsonb;
begin
  select * into g from public.games where id = p_game_id;
  if not found then return null; end if;
  v_payload := coalesce(g.payload, '{}'::jsonb);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', gp.id, 'seat_order', gp.seat_order, 'user_id', gp.user_id,
           'display_name', gp.display_name, 'name_key', public._v24_name_key(gp.display_name),
           'score', gp.score, 'is_winner', gp.is_winner,
           'deleted_at', gp.deleted_at,
           'linked_via', l.linked_via, 'account_name', pr.display_name
         ) order by gp.seat_order, gp.id), '[]'::jsonb)
    into v_parts
  from public.game_participants gp
  left join public.game_participant_links l on l.game_id = gp.game_id and l.user_id = gp.user_id
  left join public.profiles pr on pr.id = gp.user_id
  where gp.game_id = g.id;

  select coalesce(array_agg(public._v24_name_key(t)), '{}') into v_wkeys
  from unnest(string_to_array(coalesce(g.winner, ''), ',')) t;

  if jsonb_typeof(v_payload->'players') = 'array' and jsonb_array_length(v_payload->'players') > 0 then
    for v_p in select value from jsonb_array_elements(v_payload->'players') loop
      if jsonb_typeof(v_p) <> 'object' then continue; end if;
      v_name := coalesce(nullif(btrim(v_p->>'name'), ''), nullif(btrim(v_p->>'display_name'), ''), 'Player');
      v_key := public._v24_name_key(v_name);
      v_row := null;
      select * into v_row from public.game_participants
       where game_id = g.id and public._v24_name_key(display_name) = v_key
       order by seat_order, id limit 1;
      v_score := case when jsonb_typeof(v_p->'score') = 'number' then v_p->'score'
                      else to_jsonb(coalesce(v_row.score, 0)) end;
      v_win := coalesce(case when jsonb_typeof(v_p->'is_winner') = 'boolean' then (v_p->>'is_winner')::boolean end,
                        v_row.is_winner,
                        v_key = any (v_wkeys) or v_key = public._v24_name_key(g.winner));
      if jsonb_typeof(v_p->'members') = 'array' then
        v_mout := '[]'::jsonb;
        for v_m in select value from jsonb_array_elements(v_p->'members') loop
          v_name := coalesce(nullif(btrim(v_m->>'name'), ''), nullif(btrim(v_m->>'display_name'), ''), 'Player');
          v_key := public._v24_name_key(v_name);
          v_row := null;
          select * into v_row from public.game_participants
           where game_id = g.id and public._v24_name_key(display_name) = v_key
           order by seat_order, id limit 1;
          v_uid := coalesce(v_row.user_id, public._v24_try_uuid(coalesce(v_m->>'user_id', v_m->>'userId')));
          select l.linked_via into v_via from public.game_participant_links l
           where l.game_id = g.id and l.name_key = v_key and l.user_id = v_uid;
          select pr.display_name into v_acct from public.profiles pr where pr.id = v_uid;
          v_mout := v_mout || jsonb_build_array(jsonb_build_object(
            'name', v_name, 'name_key', v_key, 'user_id', v_uid,
            'display_name', coalesce(v_acct, v_name), 'linked_via', v_via,
            'deleted_at', v_row.deleted_at));
        end loop;
        select coalesce(nullif(btrim(v_p->>'name'), ''), 'Team') into v_name;
        v_obj := jsonb_build_object(
          'name', v_name, 'name_key', public._v24_name_key(v_name), 'score', v_score, 'is_winner', v_win,
          'user_id', null, 'display_name', v_name, 'linked_via', null, 'members', v_mout);
      else
        v_uid := coalesce(v_row.user_id, public._v24_try_uuid(coalesce(v_p->>'user_id', v_p->>'userId')));
        v_via := null;
        select l.linked_via into v_via from public.game_participant_links l
         where l.game_id = g.id and l.name_key = v_key and l.user_id = v_uid;
        v_acct := null;
        select pr.display_name into v_acct from public.profiles pr where pr.id = v_uid;
        v_obj := jsonb_build_object(
          'name', v_name, 'name_key', v_key, 'score', v_score, 'is_winner', v_win,
          'user_id', v_uid, 'display_name', coalesce(v_acct, v_name), 'linked_via', v_via,
          'deleted_at', v_row.deleted_at);
      end if;
      v_players := v_players || jsonb_build_array(v_obj);
    end loop;
  else
    select coalesce(jsonb_agg(jsonb_build_object(
             'name', x->>'display_name', 'name_key', x->>'name_key', 'score', x->'score',
             'is_winner', x->'is_winner', 'user_id', x->'user_id',
             'display_name', coalesce(x->>'account_name', x->>'display_name'), 'linked_via', x->'linked_via',
             'deleted_at', x->'deleted_at')
           order by ord), '[]'::jsonb)
      into v_players
    from jsonb_array_elements(v_parts) with ordinality as t(x, ord);
  end if;

  v_vkey := coalesce(nullif(btrim(v_payload->>'variation_key'), ''),
                     nullif(btrim(v_payload->>'v22VariationKey'), ''),
                     nullif(btrim(v_payload->'meta'->>'variation_key'), ''),
                     nullif(btrim(v_payload->'meta'->>'v22VariationKey'), ''),
                     nullif(btrim(g.version), ''), 'standard');
  v_vname := coalesce(nullif(btrim(v_payload->>'variation_name'), ''),
                      nullif(btrim(v_payload->>'v22VariationName'), ''),
                      nullif(btrim(v_payload->'meta'->>'variation_name'), ''),
                      nullif(btrim(v_payload->'meta'->>'v22VariationName'), ''),
                      nullif(btrim(g.version), ''), 'Standard');

  select pr.display_name into v_cname from public.profiles pr where pr.id = g.created_by;
  select pr.display_name into v_ename from public.profiles pr where pr.id = g.edited_by;

  return jsonb_build_object(
    'id', g.id,
    'client_game_id', g.client_game_id,
    'game_key', g.game_type,
    'game_type', g.game_type,
    'variation_key', v_vkey,
    'variation_name', v_vname,
    'version', g.version,
    'target', g.target,
    'group_id', g.group_id,
    'played_at', g.ended_at,
    'started_at', g.started_at,
    'created_at', g.created_at,
    'created_by', g.created_by,
    'created_by_name', v_cname,
    'edited_at', g.edited_at,
    'edited_by', g.edited_by,
    'edited_by_name', v_ename,
    'winner', coalesce(g.winner, ''),
    'is_owner', (g.created_by = p_uid),
    'can_edit', (g.created_by = p_uid),
    'payload', v_payload,
    'meta', v_payload->'meta',
    'rounds', case when jsonb_typeof(v_payload->'rounds') = 'array' then v_payload->'rounds' else '[]'::jsonb end,
    'players', v_players,
    'participants', v_parts
  );
end;
$$;
revoke all on function public._v26_game_json(uuid, uuid) from public;

create or replace function public.update_game_record(
  p_game_id uuid,
  p_edit jsonb,
  p_expected_edited_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  g public.games%rowtype;
  v_game jsonb;
  v_payload_in jsonb;
  v_parts_in jsonb;
  v_payload jsonb;
  v_players jsonb;
  v_has_winner boolean := false;
  v_winner_in text;
  v_winner text;
  v_old_winner text;
  v_has_target boolean := false;
  v_target int;
  v_has_version boolean := false;
  v_version text;
  v_type text;
  v_started timestamptz; v_has_started boolean := false;
  v_ended timestamptz;
  v_allowed uuid[];
  v_ignored int := 0;
  v_rows jsonb := '[]'::jsonb;
  v_elem jsonb; v_p jsonb; v_m jsonb;
  v_idx int := 0;
  v_name text; v_key text; v_score numeric; v_win boolean; v_u uuid; v_ru uuid;
  v_wtokens text[]; v_wrow_keys text[]; v_team_keys text[]; v_living_wkeys text[];
  v_n int;
  v_used uuid[] := '{}';
  v_match_id uuid; v_match_uid uuid;
  v_new_uid uuid;
  v_raw jsonb;
  v_locked uuid[] := '{}';
  v_ack uuid[] := '{}';
  v_plan_used uuid[] := '{}';
  v_write jsonb := '[]'::jsonb;
  v_in_id uuid;
  v_rows_win jsonb := '[]'::jsonb;
  v_stored public.game_participants%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;

  select * into g from public.games where id = p_game_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  if g.created_by is distinct from v_uid then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'Only the player who recorded this game can edit it.');
  end if;
  if p_expected_edited_at is not null
     and (g.edited_at is null
          or date_trunc('milliseconds', g.edited_at) <> date_trunc('milliseconds', p_expected_edited_at)) then
    return jsonb_build_object('ok', false, 'error', 'conflict',
      'message', 'This game was edited somewhere else. Reload it and try again.',
      'edited_at', g.edited_at, 'edited_by', g.edited_by);
  end if;

  begin
    -- ---------------------------------------------------------------- parse input
    if p_edit is null or jsonb_typeof(p_edit) <> 'object' then
      raise exception 'edit must be a JSON object' using errcode = '22023';
    end if;
    if octet_length(p_edit::text) > 600000 then
      raise exception 'edit is too large' using errcode = '22023';
    end if;

    if p_edit ? 'game' and jsonb_typeof(p_edit->'game') = 'object' then
      v_game := p_edit->'game';
      v_parts_in := p_edit->'participants';
      v_payload_in := v_game->'payload';
      if nullif(p_edit->>'game_id', '') is not null and (p_edit->>'game_id') <> p_game_id::text then
        raise exception 'game_id does not match' using errcode = '22023';
      end if;
    else
      v_game := p_edit;                       -- bare payload (back-compat): winner/target/version are top-level keys
      v_payload_in := p_edit - 'winner';
      v_parts_in := null;
    end if;
    if v_payload_in is not null and jsonb_typeof(v_payload_in) = 'null' then v_payload_in := null; end if;
    if v_payload_in is not null and jsonb_typeof(v_payload_in) <> 'object' then
      raise exception 'payload must be an object' using errcode = '22023';
    end if;
    if v_parts_in is not null and jsonb_typeof(v_parts_in) = 'null' then v_parts_in := null; end if;
    if v_parts_in is not null and jsonb_typeof(v_parts_in) <> 'array' then
      raise exception 'participants must be an array' using errcode = '22023';
    end if;

    -- game_type
    if v_game ? 'game_type' and jsonb_typeof(v_game->'game_type') = 'string' then
      v_type := btrim(v_game->>'game_type');
      if v_type = '' or length(v_type) > 60 then raise exception 'invalid game_type' using errcode = '22023'; end if;
    elsif v_game ? 'game_type' and jsonb_typeof(v_game->'game_type') <> 'null' then
      raise exception 'invalid game_type' using errcode = '22023';
    end if;

    -- winner
    if v_game ? 'winner' then
      v_has_winner := true;
      v_raw := v_game->'winner';
      if jsonb_typeof(v_raw) = 'string' then
        v_winner_in := nullif(btrim(v_raw #>> '{}'), '');
      elsif jsonb_typeof(v_raw) = 'null' then
        v_winner_in := null;
      elsif jsonb_typeof(v_raw) = 'array' then
        select nullif(string_agg(btrim(x), ', '), '') into v_winner_in from jsonb_array_elements_text(v_raw) x where btrim(x) <> '';
      else
        raise exception 'winner must be text' using errcode = '22023';
      end if;
    end if;
    if v_has_winner and length(coalesce(v_winner_in, '')) > 300 then
      raise exception 'winner is too long' using errcode = '22023';
    end if;

    -- target / version / dates
    if v_game ? 'target' then
      v_has_target := true;
      if jsonb_typeof(v_game->'target') = 'null' then v_target := null;
      elsif jsonb_typeof(v_game->'target') = 'number' and (v_game->>'target')::numeric = trunc((v_game->>'target')::numeric)
            and abs((v_game->>'target')::numeric) < 1000000000 then
        v_target := (v_game->>'target')::int;
      else raise exception 'target must be a whole number' using errcode = '22023'; end if;
    end if;
    if v_game ? 'version' then
      v_has_version := true;
      if jsonb_typeof(v_game->'version') = 'null' then v_version := null;
      elsif jsonb_typeof(v_game->'version') = 'string' then v_version := nullif(btrim(v_game->>'version'), '');
      else raise exception 'version must be text' using errcode = '22023'; end if;
      if length(coalesce(v_version, '')) > 120 then raise exception 'version is too long' using errcode = '22023'; end if;
    end if;
    if v_game ? 'ended_at' and jsonb_typeof(v_game->'ended_at') = 'string' then v_ended := (v_game->>'ended_at')::timestamptz; end if;
    if v_game ? 'started_at' then
      if jsonb_typeof(v_game->'started_at') = 'string' then v_started := (v_game->>'started_at')::timestamptz; v_has_started := true;
      elsif jsonb_typeof(v_game->'started_at') = 'null' then v_started := null; v_has_started := true; end if;
    end if;

    -- merged payload (top-level keys supplied replace the stored ones)
    v_payload := coalesce(g.payload, '{}'::jsonb) || coalesce(v_payload_in, '{}'::jsonb);
    if jsonb_typeof(v_payload->'rounds') is not null and jsonb_typeof(v_payload->'rounds') <> 'array' then
      raise exception 'rounds must be an array' using errcode = '22023';
    end if;
    if jsonb_typeof(v_payload->'rounds') = 'array' and jsonb_array_length(v_payload->'rounds') > 2000 then
      raise exception 'too many rounds' using errcode = '22023';
    end if;
    if v_payload ? 'meta' and jsonb_typeof(v_payload->'meta') not in ('object', 'null') then
      raise exception 'meta must be an object' using errcode = '22023';
    end if;
    v_players := v_payload->'players';
    if v_players is not null and jsonb_typeof(v_players) <> 'array' then
      raise exception 'players must be an array' using errcode = '22023';
    end if;

    -- ---------------------------------------------------------------- allowed accounts
    -- creator + accounts already in this game (links, existing participant rows). An edit can never add anyone else.
    select coalesce(array_agg(distinct u), '{}') into v_allowed from (
      select g.created_by as u
      union select user_id from public.game_participant_links where game_id = g.id
      union select user_id from public.game_participants where game_id = g.id and user_id is not null
    ) s where u is not null;

    v_winner := case when v_has_winner then v_winner_in else nullif(btrim(coalesce(g.winner, '')), '') end;
    select coalesce(array_agg(public._v24_name_key(t)), '{}') into v_wtokens
      from unnest(string_to_array(coalesce(v_winner, ''), ',')) t where public._v24_name_key(t) is not null;

    -- ---------------------------------------------------------------- participant rows
    if v_parts_in is not null then
      for v_elem in select value from jsonb_array_elements(v_parts_in) loop
        v_idx := v_idx + 1;
        if jsonb_typeof(v_elem) <> 'object' then raise exception 'participant must be an object' using errcode = '22023'; end if;
        v_name := btrim(coalesce(nullif(btrim(v_elem->>'display_name'), ''), v_elem->>'name', ''));
        v_score := case when v_elem ? 'score' and jsonb_typeof(v_elem->'score') <> 'null' then (v_elem->>'score')::numeric else 0 end;
        if v_elem ? 'is_winner' and jsonb_typeof(v_elem->'is_winner') not in ('boolean', 'null') then
          raise exception 'is_winner must be true or false' using errcode = '22023';
        end if;
        v_win := coalesce((case when jsonb_typeof(v_elem->'is_winner') = 'boolean' then (v_elem->>'is_winner')::boolean end), false);
        v_u := public._v24_try_uuid(coalesce(v_elem->>'user_id', v_elem->>'userId'));
        if coalesce(v_elem->>'user_id', v_elem->>'userId', '') <> '' and (v_u is null or not (v_u = any (v_allowed))) then
          v_ignored := v_ignored + 1; v_u := null;
        end if;
        v_n := case when jsonb_typeof(v_elem->'seat_order') = 'number' then floor((v_elem->>'seat_order')::numeric)::int else v_idx - 1 end;
        v_in_id := public._v24_try_uuid(v_elem->>'id');
        v_rows := v_rows || jsonb_build_array(jsonb_build_object(
          'name', v_name, 'score', v_score, 'is_winner', v_win, 'user_id', v_u, 'seat', v_n,
          'id', v_in_id,
          'has_score', (v_elem ? 'score'), 'has_win', (v_elem ? 'is_winner'),
          'has_seat', (v_elem ? 'seat_order'),
          'has_name', (coalesce(nullif(btrim(v_elem->>'display_name'), ''), v_elem->>'name', '') <> ''),
          'has_user', (coalesce(v_elem->>'user_id', v_elem->>'userId', '') <> '')));
      end loop;
    else
      if v_players is null or jsonb_array_length(v_players) = 0 then
        raise exception 'players are required' using errcode = '22023';
      end if;
      select coalesce(array_agg(public._v24_name_key(coalesce(p->>'name', p->>'display_name'))), '{}') into v_team_keys
        from jsonb_array_elements(v_players) p where jsonb_typeof(p) = 'object' and jsonb_typeof(p->'members') = 'array';
      for v_p in select value from jsonb_array_elements(v_players) loop
        if jsonb_typeof(v_p) <> 'object' then raise exception 'player must be an object' using errcode = '22023'; end if;
        v_name := btrim(coalesce(nullif(btrim(v_p->>'name'), ''), v_p->>'display_name', ''));
        v_key := public._v24_name_key(v_name);
        v_score := case when v_p ? 'score' and jsonb_typeof(v_p->'score') <> 'null' then (v_p->>'score')::numeric else 0 end;
        if v_p ? 'is_winner' and jsonb_typeof(v_p->'is_winner') not in ('boolean', 'null') then
          raise exception 'is_winner must be true or false' using errcode = '22023';
        end if;
        v_win := coalesce((case when jsonb_typeof(v_p->'is_winner') = 'boolean' then (v_p->>'is_winner')::boolean end),
                          v_key = any (v_wtokens) or v_key = public._v24_name_key(v_winner), false);
        if jsonb_typeof(v_p->'members') = 'array' and jsonb_array_length(v_p->'members') > 0 then
          for v_m in select value from jsonb_array_elements(v_p->'members') loop
            v_idx := v_idx + 1;
            v_u := public._v24_try_uuid(coalesce(v_m->>'user_id', v_m->>'userId'));
            if coalesce(v_m->>'user_id', v_m->>'userId', '') <> '' and (v_u is null or not (v_u = any (v_allowed))) then
              v_ignored := v_ignored + 1; v_u := null;
            end if;
            v_rows := v_rows || jsonb_build_array(jsonb_build_object(
              'name', btrim(coalesce(nullif(btrim(v_m->>'name'), ''), v_m->>'display_name', '')),
              'score', v_score, 'is_winner', v_win, 'user_id', v_u, 'seat', v_idx - 1,
              'id', public._v24_try_uuid(v_m->>'id'),
              'has_score', (v_p ? 'score'), 'has_win', ((v_p ? 'is_winner') or (v_m ? 'is_winner')),
              'has_seat', false,
              'has_name', (coalesce(nullif(btrim(v_m->>'name'), ''), v_m->>'display_name', '') <> ''),
              'has_user', (coalesce(v_m->>'user_id', v_m->>'userId', '') <> '')));
          end loop;
        else
          v_idx := v_idx + 1;
          v_u := public._v24_try_uuid(coalesce(v_p->>'user_id', v_p->>'userId'));
          if coalesce(v_p->>'user_id', v_p->>'userId', '') <> '' and (v_u is null or not (v_u = any (v_allowed))) then
            v_ignored := v_ignored + 1; v_u := null;
          end if;
          v_rows := v_rows || jsonb_build_array(jsonb_build_object(
            'name', v_name, 'score', v_score, 'is_winner', v_win, 'user_id', v_u, 'seat', v_idx - 1,
            'id', public._v24_try_uuid(v_p->>'id'),
            'has_score', (v_p ? 'score'), 'has_win', (v_p ? 'is_winner'),
            'has_seat', false,
            'has_name', (coalesce(nullif(btrim(v_p->>'name'), ''), v_p->>'display_name', '') <> ''),
            'has_user', (coalesce(v_p->>'user_id', v_p->>'userId', '') <> '')));
        end if;
      end loop;
    end if;

    v_n := jsonb_array_length(v_rows);
    if v_n < 1 or v_n > 100 then raise exception 'a game needs between 1 and 100 players' using errcode = '22023'; end if;
    for v_elem in select value from jsonb_array_elements(v_rows) loop
      if length(coalesce(v_elem->>'name', '')) < 1 or length(v_elem->>'name') > 80 then
        raise exception 'player names must be 1-80 characters' using errcode = '22023';
      end if;
      if abs((v_elem->>'score')::numeric) >= 1000000000 then
        raise exception 'score out of range' using errcode = '22003';
      end if;
    end loop;

    -- ---------------------------------------------------------------- locked seats (deleted_at)
    -- Seats with deleted_at set cannot be changed, relinked, or removed. Omitting one is
    -- allowed: it stays exactly as stored. The display name 'Deleted player' is not itself
    -- a lock, so a living guest with that name stays editable and claimable.
    select coalesce(array_agg(id), '{}') into v_locked
      from public.game_participants where game_id = g.id and deleted_at is not null;

    v_write := '[]'::jsonb;
    v_ack := '{}';
    v_plan_used := '{}';
    for v_elem in select value from jsonb_array_elements(v_rows) loop
      v_in_id := public._v24_try_uuid(v_elem->>'id');
      v_new_uid := (v_elem->>'user_id')::uuid;
      v_key := public._v24_name_key(v_elem->>'name');
      v_stored := null;
      v_match_id := null;

      if v_in_id is not null and v_in_id = any (v_locked) then
        select * into v_stored from public.game_participants where id = v_in_id and game_id = g.id;
      else
        if v_new_uid is not null then
          select id into v_match_id from public.game_participants
           where game_id = g.id and user_id = v_new_uid and deleted_at is null and id <> all (v_plan_used)
           order by (public._v24_name_key(display_name) = v_key) desc, seat_order, id limit 1;
        end if;
        if v_match_id is null then
          select id into v_match_id from public.game_participants
           where game_id = g.id and public._v24_name_key(display_name) = v_key
             and deleted_at is null and id <> all (v_plan_used)
           order by seat_order, id limit 1;
        end if;
        if v_match_id is not null then
          v_plan_used := v_plan_used || v_match_id;
          v_write := v_write || jsonb_build_array(v_elem);
          continue;
        end if;
        select * into v_stored from public.game_participants
         where game_id = g.id and deleted_at is not null and id <> all (v_plan_used)
           and public._v24_name_key(display_name) = v_key
         order by seat_order, id limit 1;
      end if;

      if v_stored.id is not null then
        if (coalesce((v_elem->>'has_name')::boolean, false) and (v_elem->>'name') is distinct from v_stored.display_name)
           or (coalesce((v_elem->>'has_score')::boolean, false) and (v_elem->>'score')::numeric is distinct from v_stored.score)
           or (coalesce((v_elem->>'has_win')::boolean, false) and (v_elem->>'is_winner')::boolean is distinct from v_stored.is_winner)
           or (coalesce((v_elem->>'has_seat')::boolean, false) and (v_elem->>'seat')::int is distinct from v_stored.seat_order)
           or coalesce((v_elem->>'has_user')::boolean, false)
        then
          -- An identified locked seat cannot be changed. A name-only row whose
          -- fields differ is a new guest named 'Deleted player', not a lock.
          if v_in_id is not null and v_in_id = any (v_locked) then
            return jsonb_build_object(
              'ok', false, 'error', 'seat_deleted',
              'message', 'This seat belongs to a deleted account and cannot be changed.',
              'participant_id', v_stored.id);
          end if;
          v_write := v_write || jsonb_build_array(v_elem);
          continue;
        end if;
        v_ack := v_ack || v_stored.id;
        v_plan_used := v_plan_used || v_stored.id;
        continue;
      end if;

      -- new unlocked seat
      v_write := v_write || jsonb_build_array(v_elem);
    end loop;

    -- ---------------------------------------------------------------- winner validation
    -- Living/incoming seats in v_write, plus every locked seat as stored. A locked
    -- seat's name 'Deleted player' is not added to the winner-key list when a living
    -- winner already has that name_key, so it cannot break other seats.
    v_rows_win := v_write;
    for v_stored in
      select * from public.game_participants
       where game_id = g.id and deleted_at is not null
       order by seat_order, id
    loop
      v_rows_win := v_rows_win || jsonb_build_array(jsonb_build_object(
        'name', v_stored.display_name, 'score', v_stored.score,
        'is_winner', v_stored.is_winner, 'locked', true));
    end loop;

    select coalesce(array_agg(k order by k), '{}') into v_wrow_keys
      from (
        select public._v24_name_key(e->>'name') as k
          from jsonb_array_elements(v_rows_win) e
         where (e->>'is_winner')::boolean
           and (
             coalesce((e->>'locked')::boolean, false) = false
             or not exists (
               select 1 from jsonb_array_elements(v_rows_win) u
                where coalesce((u->>'locked')::boolean, false) = false
                  and (u->>'is_winner')::boolean
                  and public._v24_name_key(u->>'name') = public._v24_name_key(e->>'name')
             )
           )
      ) s;
    if v_winner is not null then
      if coalesce(array_length(v_wrow_keys, 1), 0) = 0 then
        raise exception 'a winner is set but no player is marked as the winner' using errcode = '22023';
      end if;
      select coalesce(array_agg(k order by k), '{}') into v_wtokens from unnest(v_wtokens) k;
      if not (v_wtokens = v_wrow_keys
              or exists (select 1 from jsonb_array_elements(coalesce(v_players, '[]'::jsonb)) p
                          where jsonb_typeof(p) = 'object' and jsonb_typeof(p->'members') = 'array'
                            and jsonb_array_length(p->'members') > 0
                            and public._v24_name_key(coalesce(p->>'name', p->>'display_name')) = public._v24_name_key(v_winner))) then
        -- Only this mismatch: the winner string dropped a locked seat's name while that
        -- seat's stored is_winner is still true. Every living winner still matches.
        select coalesce(array_agg(k order by k), '{}') into v_living_wkeys
          from (
            select public._v24_name_key(e->>'name') as k
              from jsonb_array_elements(v_rows_win) e
             where (e->>'is_winner')::boolean
               and coalesce((e->>'locked')::boolean, false) = false
          ) s;
        if v_wtokens = v_living_wkeys
           and exists (
             select 1 from public.game_participants gp
              where gp.game_id = g.id and gp.deleted_at is not null and gp.is_winner
                and public._v24_name_key(gp.display_name) <> all (v_wtokens)
           ) then
          select gp.id into v_in_id
            from public.game_participants gp
           where gp.game_id = g.id and gp.deleted_at is not null and gp.is_winner
             and public._v24_name_key(gp.display_name) <> all (v_wtokens)
           order by gp.seat_order, gp.id
           limit 1;
          return jsonb_build_object(
            'ok', false, 'error', 'seat_deleted',
            'message', 'This seat belongs to a deleted account and cannot be changed.',
            'participant_id', v_in_id);
        end if;
        raise exception 'winner does not match the players marked as winners' using errcode = '22023';
      end if;
    elsif coalesce(array_length(v_wrow_keys, 1), 0) > 0 then
      raise exception 'players are marked as winners but no winner is set' using errcode = '22023';
    end if;

    -- ---------------------------------------------------------------- write (participants in place, links, game)
    v_payload := public._v26_sanitize_payload_users(v_payload, v_allowed);
    v_old_winner := g.winner;

    for v_elem in select value from jsonb_array_elements(v_write) loop
      v_key := public._v24_name_key(v_elem->>'name');
      v_new_uid := (v_elem->>'user_id')::uuid;
      v_match_id := null; v_match_uid := null;
      if v_new_uid is not null then
        select id, user_id into v_match_id, v_match_uid from public.game_participants
         where game_id = g.id and user_id = v_new_uid and deleted_at is null and id <> all (v_used)
         order by (public._v24_name_key(display_name) = v_key) desc, seat_order, id limit 1;
      end if;
      if v_match_id is null then
        select id, user_id into v_match_id, v_match_uid from public.game_participants
         where game_id = g.id and public._v24_name_key(display_name) = v_key
           and deleted_at is null and id <> all (v_used)
         order by seat_order, id limit 1;
      end if;
      if v_match_id is not null then
        update public.game_participants
           set display_name = v_elem->>'name',
               score = (v_elem->>'score')::numeric,
               is_winner = (v_elem->>'is_winner')::boolean,
               seat_order = (v_elem->>'seat')::int,
               user_id = coalesce(v_new_uid, v_match_uid)
         where id = v_match_id;
        v_used := v_used || v_match_id;
      else
        insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
        values (g.id, v_new_uid, v_elem->>'name', (v_elem->>'score')::numeric, (v_elem->>'is_winner')::boolean, (v_elem->>'seat')::int)
        returning id into v_match_id;
        v_used := v_used || v_match_id;
      end if;
    end loop;

    -- locked seats always survive, even when the edit omits them
    if cardinality(v_locked) > 0 then
      v_used := v_used || v_locked;
    end if;

    -- removed players: touch (so a user_id-filtered realtime event fires) then delete
    update public.game_participants set score = score where game_id = g.id and id <> all (v_used) and deleted_at is null;
    delete from public.game_participants where game_id = g.id and id <> all (v_used) and deleted_at is null;

    -- links: drop links for accounts no longer in the game, follow renames, refill any NULL user_id from links
    delete from public.game_participant_links l
     where l.game_id = g.id
       and not exists (select 1 from public.game_participants gp where gp.game_id = g.id and gp.user_id = l.user_id);
    update public.game_participant_links l
       set name_key = s.k, display_name = s.dn
      from (select distinct on (gp.user_id) gp.user_id, gp.display_name as dn, public._v24_name_key(gp.display_name) as k
              from public.game_participants gp
             where gp.game_id = g.id and gp.user_id is not null
             order by gp.user_id, gp.seat_order) s
     where l.game_id = g.id and l.user_id = s.user_id and l.name_key is distinct from s.k
       and not exists (select 1 from public.game_participant_links l2
                        where l2.game_id = g.id and l2.name_key = s.k and l2.user_id <> l.user_id);
    update public.game_participants gp
       set user_id = l.user_id
      from public.game_participant_links l
     where gp.game_id = g.id and l.game_id = g.id and gp.user_id is null
       and gp.deleted_at is null
       and public._v24_name_key(gp.display_name) = l.name_key;

    perform set_config('tallyit.v26_edit', 'on', true);
    update public.games
       set game_type = coalesce(v_type, game_type),
           winner = v_winner,
           target = case when v_has_target then v_target else target end,
           version = case when v_has_version then v_version else version end,
           started_at = case when v_has_started then v_started else started_at end,
           ended_at = coalesce(v_ended, ended_at),
           payload = v_payload,
           edited_at = clock_timestamp(),
           edited_by = v_uid
     where id = g.id;
    perform set_config('tallyit.v26_edit', '', true);

  exception
    when invalid_parameter_value or invalid_text_representation or numeric_value_out_of_range
         or invalid_datetime_format or datetime_field_overflow or check_violation
         or string_data_right_truncation or null_value_not_allowed then
      return jsonb_build_object('ok', false, 'error', 'invalid_payload', 'message', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true,
    'game', public._v26_game_json(g.id, v_uid),
    'winner_changed', (lower(btrim(coalesce(v_old_winner, ''))) <> lower(btrim(coalesce(v_winner, '')))),
    'ignored_user_ids', v_ignored
  );
end;
$$;
revoke all on function public.update_game_record(uuid, jsonb, timestamptz) from public;
grant execute on function public.update_game_record(uuid, jsonb, timestamptz) to anon, authenticated;


-- -----------------------------------------------------------------------------
-- v24 helpers: never attach a link to a deleted_at seat, never resolve one by id
-- -----------------------------------------------------------------------------
create or replace function public._v24_payload_with_links(p_payload jsonb, p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_out jsonb := '[]'::jsonb;
  v_p jsonb;
  v_m jsonb;
  v_mout jsonb;
  v_uid uuid;
begin
  if p_payload is null or jsonb_typeof(p_payload->'players') is distinct from 'array' then
    return p_payload;
  end if;
  if not exists (select 1 from public.game_participant_links where game_id = p_game_id) then
    return p_payload;
  end if;

  for v_p in select value from jsonb_array_elements(p_payload->'players') loop
    if jsonb_typeof(v_p) = 'object' then
      if jsonb_typeof(v_p->'members') = 'array' then
        v_mout := '[]'::jsonb;
        for v_m in select value from jsonb_array_elements(v_p->'members') loop
          if jsonb_typeof(v_m) = 'object' and coalesce(v_m->>'user_id', v_m->>'userId', '') = '' then
            select l.user_id into v_uid
            from public.game_participant_links l
            where l.game_id = p_game_id
              and l.name_key = public._v24_name_key(coalesce(v_m->>'name', v_m->>'display_name'))
              and exists (
                select 1 from public.game_participants gp
                 where gp.game_id = p_game_id
                   and public._v24_name_key(gp.display_name) = l.name_key
                   and gp.deleted_at is null
                   and (gp.user_id is null or gp.user_id = l.user_id)
              );
            if v_uid is not null then
              v_m := v_m || jsonb_build_object('user_id', v_uid);
            end if;
          end if;
          v_mout := v_mout || jsonb_build_array(v_m);
        end loop;
        v_p := jsonb_set(v_p, '{members}', v_mout);
      elsif coalesce(v_p->>'user_id', v_p->>'userId', '') = '' then
        select l.user_id into v_uid
        from public.game_participant_links l
        where l.game_id = p_game_id
          and l.name_key = public._v24_name_key(coalesce(v_p->>'name', v_p->>'display_name'))
          and exists (
            select 1 from public.game_participants gp
             where gp.game_id = p_game_id
               and public._v24_name_key(gp.display_name) = l.name_key
               and gp.deleted_at is null
               and (gp.user_id is null or gp.user_id = l.user_id)
          );
        if v_uid is not null then
          v_p := v_p || jsonb_build_object('user_id', v_uid);
        end if;
      end if;
    end if;
    v_out := v_out || jsonb_build_array(v_p);
  end loop;

  return jsonb_set(p_payload, '{players}', v_out);
end;
$$;

revoke all on function public._v24_payload_with_links(jsonb, uuid) from public;

create or replace function public._v24_participant_apply_link()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.user_id is null and new.deleted_at is null then
    select l.user_id into new.user_id
    from public.game_participant_links l
    where l.game_id = new.game_id
      and l.name_key = public._v24_name_key(new.display_name);
  end if;
  return new;
end;
$$;

create or replace function public._v24_apply_link(
  p_game_id uuid,
  p_name_key text,
  p_user_id uuid,
  p_linked_by uuid,
  p_via text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_display text;
  v_rows int;
begin
  select gp.display_name into v_display
  from public.game_participants gp
  where gp.game_id = p_game_id
    and public._v24_name_key(gp.display_name) = p_name_key
    and gp.deleted_at is null
  order by gp.seat_order
  limit 1;

  if v_display is null then
    -- Distinguish a seat that only exists as a deleted lock from a missing name.
    if exists (
      select 1 from public.game_participants gp
      where gp.game_id = p_game_id
        and public._v24_name_key(gp.display_name) = p_name_key
        and gp.deleted_at is not null
    ) then
      return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be linked.');
    end if;
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'That player is not in this game.');
  end if;

  if exists (
    select 1 from public.game_participants gp
    where gp.game_id = p_game_id and public._v24_name_key(gp.display_name) = p_name_key
      and gp.deleted_at is null
      and gp.user_id is not null and gp.user_id <> p_user_id
  ) then
    return jsonb_build_object('ok', false, 'code', 'already_linked', 'error', 'That player is already linked to another account.');
  end if;

  if exists (
    select 1 from public.game_participants gp
    where gp.game_id = p_game_id and gp.user_id = p_user_id
      and gp.deleted_at is null
      and public._v24_name_key(gp.display_name) is distinct from p_name_key
  ) then
    return jsonb_build_object('ok', false, 'code', 'user_already_in_game', 'error', 'That account is already a different player in this game.');
  end if;

  insert into public.game_participant_links (game_id, name_key, display_name, user_id, linked_by, linked_via)
  values (p_game_id, p_name_key, v_display, p_user_id, p_linked_by, p_via)
  on conflict (game_id, name_key) do update
    set user_id = excluded.user_id,
        linked_by = excluded.linked_by,
        linked_via = excluded.linked_via,
        created_at = now();

  update public.game_participants gp
  set user_id = p_user_id
  where gp.game_id = p_game_id
    and public._v24_name_key(gp.display_name) = p_name_key
    and gp.deleted_at is null;
  get diagnostics v_rows = row_count;

  -- Re-run the payload trigger so team rows (payload.players[].members) pick up the link
  update public.games g set payload = g.payload where g.id = p_game_id;

  return jsonb_build_object(
    'ok', true,
    'game_id', p_game_id,
    'participant_name', v_display,
    'user_id', p_user_id,
    'linked_via', p_via,
    'rows_linked', v_rows
  );
end;
$$;

revoke all on function public._v24_apply_link(uuid, text, uuid, uuid, text) from public;

create or replace function public._v24_resolve_participant(p_game_id uuid, p_participant text)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_pid uuid := public._v24_try_uuid(trim(coalesce(p_participant, '')));
  v_name text;
begin
  if v_pid is not null then
    select gp.display_name into v_name
    from public.game_participants gp
    where gp.id = v_pid and gp.game_id = p_game_id and gp.deleted_at is null;
    if v_name is not null then
      return public._v24_name_key(v_name);
    end if;
    -- UUID of a deleted seat must not resolve to the 'deleted player' name_key
    -- (that would retarget a living guest with the same name).
    if exists (
      select 1 from public.game_participants gp
      where gp.id = v_pid and gp.game_id = p_game_id and gp.deleted_at is not null
    ) then
      return null;
    end if;
  end if;
  return public._v24_name_key(p_participant);
end;
$$;

revoke all on function public._v24_resolve_participant(uuid, text) from public;

-- -----------------------------------------------------------------------------
-- Claim / suggest RPCs: skip deleted_at seats. create_participant_claim keeps
-- v28's extensions.gen_random_bytes(18) qualification.
-- -----------------------------------------------------------------------------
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
  if v_key is null then
    -- UUID of a deleted seat, or empty input
    if public._v24_try_uuid(trim(coalesce(p_participant, ''))) is not null then
      return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be claimed.');
    end if;
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'Pick a player from this game.');
  end if;

  select gp.display_name into v_name
  from public.game_participants gp
  where gp.game_id = p_game_id
    and public._v24_name_key(gp.display_name) = v_key
    and gp.deleted_at is null
  order by gp.seat_order limit 1;
  if v_name is null then
    if exists (
      select 1 from public.game_participants gp
      where gp.game_id = p_game_id
        and public._v24_name_key(gp.display_name) = v_key
        and gp.deleted_at is not null
    ) then
      return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be claimed.');
    end if;
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'Pick a player from this game.');
  end if;
  if exists (
    select 1 from public.game_participants gp
    where gp.game_id = p_game_id
      and public._v24_name_key(gp.display_name) = v_key
      and gp.deleted_at is null
      and gp.user_id is not null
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

create or replace function public.claim_game_participant(p_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_c public.participant_claims%rowtype;
  v_res jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_signed_in', 'error', 'Sign in to claim this game.');
  end if;

  select * into v_c from public.participant_claims c
  where c.token = trim(coalesce(p_token, ''))
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'invalid_token', 'error', 'This claim link is not valid.');
  end if;
  if v_c.revoked_at is not null then
    return jsonb_build_object('ok', false, 'code', 'revoked', 'error', 'This claim link was cancelled.');
  end if;
  if v_c.claimed_at is not null then
    if v_c.claimed_by = v_uid then
      return jsonb_build_object('ok', true, 'already_claimed', true, 'game_id', v_c.game_id, 'participant_name', v_c.participant_name);
    end if;
    return jsonb_build_object('ok', false, 'code', 'claimed', 'error', 'Someone already claimed this spot.');
  end if;
  if v_c.expires_at <= now() then
    return jsonb_build_object('ok', false, 'code', 'expired', 'error', 'This claim link has expired. Ask your friend for a new one.');
  end if;

  if not exists (
    select 1 from public.game_participants gp
    where gp.game_id = v_c.game_id
      and public._v24_name_key(gp.display_name) = v_c.name_key
      and gp.deleted_at is null
  ) then
    return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be claimed.');
  end if;

  perform public.ensure_my_profile(null);

  v_res := public._v24_apply_link(v_c.game_id, v_c.name_key, v_uid, v_uid, 'claim');
  if coalesce((v_res->>'ok')::boolean, false) then
    update public.participant_claims set claimed_by = v_uid, claimed_at = now() where id = v_c.id;
  end if;
  return v_res;
end;
$$;

revoke all on function public.claim_game_participant(text) from public;
grant execute on function public.claim_game_participant(text) to authenticated;

create or replace function public.suggest_my_unlinked_games()
returns table (
  game_id uuid,
  participant_id uuid,
  participant_name text,
  game_type text,
  version text,
  ended_at timestamptz,
  creator_id uuid,
  creator_name text,
  score numeric,
  is_winner boolean,
  match_reason text
)
language sql
stable
security definer
set search_path = public
as $$
  select distinct on (g.id)
    g.id,
    gp.id,
    gp.display_name,
    g.game_type,
    g.version,
    g.ended_at,
    g.created_by,
    cp.display_name,
    gp.score,
    gp.is_winner,
    k.reason
  from public._v24_my_name_keys(auth.uid()) k
  join public.game_participants gp
    on public._v24_name_key(gp.display_name) = k.name_key
   and gp.user_id is null
   and gp.deleted_at is null
  join public.games g on g.id = gp.game_id
  left join public.profiles cp on cp.id = g.created_by
  where auth.uid() is not null
    and g.created_by <> auth.uid()
    and public._v24_are_friends(auth.uid(), g.created_by)
    and not exists (
      select 1 from public.game_participants mine
      where mine.game_id = g.id and mine.user_id = auth.uid()
    )
  order by g.id, gp.seat_order
  limit 100;
$$;

revoke all on function public.suggest_my_unlinked_games() from public;
grant execute on function public.suggest_my_unlinked_games() to authenticated;

create or replace function public.claim_suggested_participant(p_participant_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_gp public.game_participants%rowtype;
  v_creator uuid;
  v_key text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_signed_in', 'error', 'Sign in first.');
  end if;

  select * into v_gp from public.game_participants gp where gp.id = p_participant_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'That game is no longer available.');
  end if;
  if v_gp.deleted_at is not null then
    return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be claimed.');
  end if;

  select g.created_by into v_creator from public.games g where g.id = v_gp.game_id;
  v_key := public._v24_name_key(v_gp.display_name);

  if v_creator = v_uid then
    return jsonb_build_object('ok', false, 'code', 'use_link', 'error', 'You recorded this game. Link players from the game instead.');
  end if;
  if not public._v24_are_friends(v_uid, v_creator) then
    return jsonb_build_object('ok', false, 'code', 'not_friends', 'error', 'You can only claim games recorded by your friends.');
  end if;
  if not exists (select 1 from public._v24_my_name_keys(v_uid) k where k.name_key = v_key) then
    return jsonb_build_object('ok', false, 'code', 'name_mismatch', 'error', 'That name does not match your profile. Ask your friend for a claim link.');
  end if;

  return public._v24_apply_link(v_gp.game_id, v_key, v_uid, v_uid, 'suggestion');
end;
$$;

revoke all on function public.claim_suggested_participant(uuid) from public;
grant execute on function public.claim_suggested_participant(uuid) to authenticated;

create or replace function public.link_game_participant(
  p_game_id uuid,
  p_participant text,
  p_user_id uuid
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
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'code', 'not_signed_in', 'error', 'Sign in to link players.');
  end if;
  if p_game_id is null or p_user_id is null then
    return jsonb_build_object('ok', false, 'code', 'bad_request', 'error', 'Missing game or friend.');
  end if;

  select g.created_by into v_creator from public.games g where g.id = p_game_id;
  if v_creator is null then
    return jsonb_build_object('ok', false, 'code', 'game_not_found', 'error', 'Game not found.');
  end if;
  if v_creator <> v_uid then
    return jsonb_build_object('ok', false, 'code', 'forbidden', 'error', 'Only the person who recorded this game can link players.');
  end if;
  if p_user_id <> v_uid and not public._v24_are_friends(v_uid, p_user_id) then
    return jsonb_build_object('ok', false, 'code', 'not_friends', 'error', 'You can only link players who are your friends.');
  end if;

  v_key := public._v24_resolve_participant(p_game_id, p_participant);
  if v_key is null then
    if public._v24_try_uuid(trim(coalesce(p_participant, ''))) is not null
       and exists (
         select 1 from public.game_participants gp
         where gp.game_id = p_game_id
           and gp.id = public._v24_try_uuid(trim(p_participant))
           and gp.deleted_at is not null
       )
    then
      return jsonb_build_object('ok', false, 'code', 'seat_deleted', 'error', 'This seat belongs to a deleted account and cannot be linked.');
    end if;
    return jsonb_build_object('ok', false, 'code', 'participant_not_found', 'error', 'Pick a player from this game.');
  end if;

  return public._v24_apply_link(p_game_id, v_key, p_user_id, v_uid, 'creator');
end;
$$;

revoke all on function public.link_game_participant(uuid, text, uuid) from public;
grant execute on function public.link_game_participant(uuid, text, uuid) to authenticated;
