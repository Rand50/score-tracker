-- =============================================================================
-- TallyIt v30.1 - Friends Feed shows the viewer's own posted games
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v30_game_notes.sql (it replaces ONE function of
-- v30 section 11, public.list_feed_games, and uses v30's idx_games_feed_recorder,
-- idx_game_participants_feed, game_participants.game_posted_at and public._v30_feed_item).
--
-- DECISION (2026-12-02, Rand's own words at 7:54 PM ET, relayed by TallyIt Manager as STM-40):
-- "your own posted games show in your Feed". Reverses the v30 call (2026-12-01) that left the
-- viewer's own recorded games out.
--
-- NEW FEED RULE: a game is listed when it is posted (games.is_posted) AND
--   ( the viewer recorded it (games.created_by = auth.uid())
--     OR an ACCEPTED friend of the viewer recorded it
--     OR an ACCEPTED friend of the viewer has a LIVE seat in it (game_participants.user_id = friend,
--        deleted_at is null) ).
--   The viewer merely having a seat in it still does not qualify a game (unchanged from v30).
--   Pending / declined friends, strangers, group-only members and deleted seats never qualify.
--   One row per game even when several clauses match (set union on (id, posted_at)).
--
-- CHANGES (list_feed_games only; signature, grants, SECURITY DEFINER, search_path, return type jsonb unchanged):
--   1. a third source in the candidate union: the viewer's own posted games, one index range on
--      idx_games_feed_recorder (created_by, posted_at desc, id desc) where is_posted, top (limit+1).
--   2. the friend-seat source no longer filters out games the viewer recorded (the union dedupes).
--   3. every item gains is_mine boolean: true when games.created_by = the viewer. For an own game
--      recorder_is_friend is false and via_friend_name is null ("with X" is only for games a
--      non-friend recorded). All other item fields, ordering and paging are unchanged:
--        order posted_at desc, id desc; keyset p_before_posted_at / p_before_id strictly before the
--        cursor; p_limit default 20 clamped 1..50; -> {ok, games[], next_cursor {posted_at,id}|null}
--        | {ok:false, error:'not_signed_in'|'invalid_input', message}.
--   BREAKING? No. Same name, args and return type (jsonb), so CREATE OR REPLACE works with no drop;
--   the only response change is the additive "is_mine" key and own games now appearing. A client
--   that does not know is_mine would show your own cards like any other card.
--   Every UPDATE/DELETE: none in this file (safeupdate-safe by construction).
--
-- DRY-RUN PLAN (Release & QA only; Backend never applies this):
--   0. Credentials from the environment only; never print them.
--   1. Confirm v30 is live: select to_regprocedure('public.list_feed_games(timestamptz,uuid,int)') is not null
--      and to_regprocedure('public._v30_feed_item(uuid,uuid)') is not null.
--      Save before: select md5(pg_get_functiondef('public.list_feed_games(timestamptz,uuid,int)'::regprocedure));
--      and counts of games / game_participants / friendships (this file touches no data).
--   2. BEGIN; \i supabase_v30_1_feed_own_posts.sql; check: function def now contains 'is_mine';
--      anon cannot execute it, authenticated can (has_function_privilege); row counts unchanged;
--      ROLLBACK; confirm md5 equals step 1.
--   3. Apply in a transaction and COMMIT; apply once more (idempotent: function def md5 identical).
--   4. Smoke as the QA account through PostgREST (not the SQL console, which does not load safeupdate):
--      rpc/list_feed_games {p_limit:5} -> ok:true, every game has is_mine; own posted games have
--      is_mine true; an own unposted game is absent. Optionally compare with the v30 shape.
--
-- ROLLBACK (read-only function, no data, safe any time): run supabase_v30_1_feed_own_posts_rollback.sql,
--   which restores the exact v30 list_feed_games body (tests/run_v30_1_sql.sh proves the function
--   definition is byte-identical to a v30-only database, and that the v30 suites pass again).
-- =============================================================================

create or replace function public.list_feed_games(
  p_before_posted_at timestamptz default null,
  p_before_id uuid default null,
  p_limit int default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_bid uuid := coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid);
  v_ids uuid[];
  v_ats timestamptz[];
  v_more boolean;
  v_games jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_before_id is not null and p_before_posted_at is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Cursor needs posted_at and id.');
  end if;

  with fr as (
    select case when f.requester_id = v_uid then f.addressee_id else f.requester_id end as fid
      from public.friendships f
     where f.status = 'accepted' and (f.requester_id = v_uid or f.addressee_id = v_uid)
  ), c as (
    -- recorded by the caller (v30.1): one index range, top (limit+1)
    (select g.id, g.posted_at
       from public.games g
      where g.created_by = v_uid and g.is_posted
        and (p_before_posted_at is null or (g.posted_at, g.id) < (p_before_posted_at, v_bid))
      order by g.posted_at desc, g.id desc
      limit v_limit + 1)
    union
    -- recorded by a friend: one index range per friend, top (limit+1) each
    select x.id, x.posted_at
      from fr cross join lateral (
        select g.id, g.posted_at from public.games g
         where g.created_by = fr.fid and g.is_posted and fr.fid <> v_uid
           and (p_before_posted_at is null or (g.posted_at, g.id) < (p_before_posted_at, v_bid))
         order by g.posted_at desc, g.id desc
         limit v_limit + 1) x
    union
    -- a friend has a live seat: one index range per friend on idx_game_participants_feed,
    -- distinct games, top (limit+1) each (a game the caller recorded is deduped by the union)
    select y.id, y.posted_at
      from (select distinct fid from fr where fid <> v_uid) u
      cross join lateral (
        select distinct gp.game_id as id, gp.game_posted_at as posted_at
          from public.game_participants gp
          join public.games g on g.id = gp.game_id and g.is_posted
         where gp.user_id = u.fid and gp.deleted_at is null and gp.game_posted_at is not null
           and (p_before_posted_at is null or (gp.game_posted_at, gp.game_id) < (p_before_posted_at, v_bid))
         order by gp.game_posted_at desc, gp.game_id desc
         limit v_limit + 1) y
  ), pg as (
    select id, posted_at from c order by posted_at desc, id desc limit v_limit + 1
  )
  select array_agg(id order by posted_at desc, id desc), array_agg(posted_at order by posted_at desc, id desc)
    into v_ids, v_ats from pg;

  v_more := coalesce(cardinality(v_ids), 0) > v_limit;
  if v_more then
    v_ids := v_ids[1:v_limit]; v_ats := v_ats[1:v_limit];
  end if;
  select coalesce(jsonb_agg(
           case when m.mine
                then (public._v30_feed_item(u.id, v_uid) || jsonb_build_object('via_friend_name', null::text, 'recorder_is_friend', false, 'is_mine', true))
                else (public._v30_feed_item(u.id, v_uid) || jsonb_build_object('is_mine', false)) end
           order by u.o), '[]'::jsonb)
    into v_games
    from unnest(coalesce(v_ids, '{}')) with ordinality as u(id, o)
    cross join lateral (select exists (select 1 from public.games g where g.id = u.id and g.created_by = v_uid) as mine) m;

  return jsonb_build_object('ok', true, 'games', v_games,
    'next_cursor', case when v_more then jsonb_build_object('posted_at', v_ats[v_limit], 'id', v_ids[v_limit]) end);
end;
$$;
revoke all on function public.list_feed_games(timestamptz, uuid, int) from public, anon;
grant execute on function public.list_feed_games(timestamptz, uuid, int) to authenticated;
