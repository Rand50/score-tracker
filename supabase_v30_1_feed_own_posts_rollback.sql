-- =============================================================================
-- TallyIt v30.1 ROLLBACK - restores the v30 list_feed_games body (own posted games excluded again,
-- no is_mine key). Read-only function, no data touched, safe at any time, safe to run more than once.
-- The body below is copied verbatim from supabase_v30_game_notes.sql section 11 (tests/run_v30_1_sql.sh
-- checks the restored function definition is identical to a v30-only database).
-- Needs v30 applied. Never run by Backend; Release & QA applies it only if told to.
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
    -- recorded by a friend: one index range per friend, top (limit+1) each
    select x.id, x.posted_at
      from fr cross join lateral (
        select g.id, g.posted_at from public.games g
         where g.created_by = fr.fid and g.is_posted and fr.fid <> v_uid
           and (p_before_posted_at is null or (g.posted_at, g.id) < (p_before_posted_at, v_bid))
         order by g.posted_at desc, g.id desc
         limit v_limit + 1) x
    union
    -- a friend has a live seat, not recorded by the caller: one index range per friend on
    -- idx_game_participants_feed, distinct games, top (limit+1) each
    select y.id, y.posted_at
      from (select distinct fid from fr where fid <> v_uid) u
      cross join lateral (
        select distinct gp.game_id as id, gp.game_posted_at as posted_at
          from public.game_participants gp
          join public.games g on g.id = gp.game_id and g.is_posted and g.created_by is distinct from v_uid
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
  select coalesce(jsonb_agg(public._v30_feed_item(u.id, v_uid) order by u.o), '[]'::jsonb)
    into v_games from unnest(coalesce(v_ids, '{}')) with ordinality as u(id, o);

  return jsonb_build_object('ok', true, 'games', v_games,
    'next_cursor', case when v_more then jsonb_build_object('posted_at', v_ats[v_limit], 'id', v_ids[v_limit]) end);
end;
$$;
revoke all on function public.list_feed_games(timestamptz, uuid, int) from public, anon;
grant execute on function public.list_feed_games(timestamptz, uuid, int) to authenticated;
