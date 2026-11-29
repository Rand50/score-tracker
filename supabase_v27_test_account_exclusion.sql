-- =============================================================================
-- TallyIt v27 - Mark and exclude test accounts from admin stats and drill-downs
-- Safe to run more than once. Run AFTER supabase_v26_favorites_game_edit.sql.
--
-- Adds public.profiles.is_test_account boolean not null default false, plus
-- helpers that identify test users and test-only games/groups. Rewrites
-- get_admin_stats() (from v22) and the v25 admin_list_* / admin_drilldown
-- functions so their totals stay reconciled after the filter:
--   * users: profiles with is_test_account = true are omitted
--   * plays / by_game / by_variation / daily_plays_30d: game_play_events
--     whose user_id is a test account are omitted (anonymous events stay)
--   * shared games: games created solely by test accounts are omitted
--     (creator is a test account AND no linked participant is a non-test user).
--     A test-created game that also has a real linked player is kept.
--   * friendships: rows where either party is a test account are omitted
--   * groups: groups created by a test account with no non-test members
--   * game_requests / community_variations: rows authored by a test account
-- admin_get_shared_game(id) still returns a test-only game by id (inspect).
-- The flag cannot be flipped by a non-admin authenticated/anon client;
-- postgres / service_role / is_admin() may set it.
--
-- Until this file is applied on live, a QA user can still be flagged in
-- auth.users.raw_user_meta_data.is_test_account and will appear in counts.
--
-- DRY-RUN PLAN (Release & QA only; do not apply from this branch push):
--   1. Record before counts:
--        select count(*) from public.profiles;
--        select count(*) from public.profiles where is_test_account;  -- after col exists: 0 or current
--        select count(*) from public.game_play_events;
--        select count(*) from public.games;
--        select (get_admin_stats()->'totals') as totals;  -- as admin
--   2. BEGIN; \i supabase_v27_test_account_exclusion.sql
--      Re-run the count queries and a smoke get_admin_stats() / admin_list_users()
--      as admin, plus is_admin() as a non-admin (still 42501). ROLLBACK;
--      Confirm before counts are unchanged after rollback.
--   3. Apply in a transaction and COMMIT only if verification inside it looks right.
--   4. Re-check counts (profiles / events / games row counts must be unchanged;
--      admin totals drop only by the test-flagged rows, if any are already set).
--
-- ROLLBACK NOTES:
--   Re-apply supabase_v22_migration.sql from the get_admin_stats() definition
--   through its grant, then re-apply supabase_v25_admin_drilldown.sql in full
--   (restores the unfiltered functions). Then:
--     drop trigger if exists trg_v27_protect_is_test_account on public.profiles;
--     drop function if exists public._v27_protect_is_test_account();
--     drop function if exists public._v27_can_set_test_flag();
--     drop function if exists public._v27_is_test_only_group(uuid);
--     drop function if exists public._v27_is_test_only_game(uuid);
--     drop function if exists public._v27_is_test_user(uuid);
--   Dropping the column is destructive (loses flags) and needs approval:
--     alter table public.profiles drop column if exists is_test_account;
--   Data in profiles / games / events is not rewritten by this migration, so
--   rolling back functions alone restores previous totals.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Flag column
-- -----------------------------------------------------------------------------
alter table public.profiles
  add column if not exists is_test_account boolean not null default false;

create index if not exists idx_profiles_is_test_account
  on public.profiles (id)
  where is_test_account;

-- -----------------------------------------------------------------------------
-- 2. Helpers (not granted to clients)
-- -----------------------------------------------------------------------------
create or replace function public._v27_is_test_user(p_id uuid)
returns boolean
language sql
stable
parallel safe
set search_path = public
as $$
  select coalesce((
    select p.is_test_account from public.profiles p where p.id = p_id
  ), false);
$$;

create or replace function public._v27_is_test_only_game(p_game_id uuid)
returns boolean
language sql
stable
parallel safe
set search_path = public
as $$
  select exists (
    select 1
    from public.games g
    where g.id = p_game_id
      and public._v27_is_test_user(g.created_by)
      and not exists (
        select 1
        from public.game_participants gp
        where gp.game_id = g.id
          and gp.user_id is not null
          and not public._v27_is_test_user(gp.user_id)
      )
  );
$$;

create or replace function public._v27_is_test_only_group(p_group_id uuid)
returns boolean
language sql
stable
parallel safe
set search_path = public
as $$
  select exists (
    select 1
    from public.groups g
    where g.id = p_group_id
      and public._v27_is_test_user(g.created_by)
      and not exists (
        select 1
        from public.group_members m
        where m.group_id = g.id
          and not public._v27_is_test_user(m.user_id)
      )
  );
$$;

create or replace function public._v27_can_set_test_flag()
returns boolean
language plpgsql
stable
set search_path = public
as $$
begin
  -- Invoker rights: current_user is the role performing the write
  -- (postgres / service_role / authenticated). Do not use SECURITY DEFINER
  -- here, and do not use auth.role(), which defaults to 'anon' with no JWT.
  if current_user in ('postgres', 'supabase_admin', 'supabase_auth_admin', 'service_role') then
    return true;
  end if;
  if public.is_admin() then
    return true;
  end if;
  return false;
end;
$$;

create or replace function public._v27_protect_is_test_account()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_test_account is true and not public._v27_can_set_test_flag() then
      raise exception 'forbidden' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.is_test_account is distinct from old.is_test_account
     and not public._v27_can_set_test_flag() then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_v27_protect_is_test_account on public.profiles;
create trigger trg_v27_protect_is_test_account
  before insert or update of is_test_account on public.profiles
  for each row execute function public._v27_protect_is_test_account();

revoke all on function public._v27_is_test_user(uuid) from public, anon, authenticated;
revoke all on function public._v27_is_test_only_game(uuid) from public, anon, authenticated;
revoke all on function public._v27_is_test_only_group(uuid) from public, anon, authenticated;
revoke all on function public._v27_protect_is_test_account() from public, anon, authenticated;
-- The trigger runs as the invoker and must be able to call this helper.
-- It only returns a boolean; it does not expose other users' rows.
revoke all on function public._v27_can_set_test_flag() from public, anon;
grant execute on function public._v27_can_set_test_flag() to authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. get_admin_stats() — same shape as v22, with test-account filters
-- -----------------------------------------------------------------------------
create or replace function public.get_admin_stats()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_totals jsonb;
  v_by_game jsonb;
  v_by_variation jsonb;
  v_daily_30d jsonb;
  v_recent_requests jsonb;
  v_community_variations jsonb;
  v_now timestamptz := now();
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'total_plays', (select count(*) from public.game_play_events e where not public._v27_is_test_user(e.user_id)),
    'plays_7d', (select count(*) from public.game_play_events e where not public._v27_is_test_user(e.user_id) and e.created_at >= v_now - interval '7 days'),
    'plays_30d', (select count(*) from public.game_play_events e where not public._v27_is_test_user(e.user_id) and e.created_at >= v_now - interval '30 days'),
    'shared_games_total', (select count(*) from public.games g where not public._v27_is_test_only_game(g.id)),
    'shared_games_7d', (select count(*) from public.games g where not public._v27_is_test_only_game(g.id) and g.created_at >= v_now - interval '7 days'),
    'shared_games_30d', (select count(*) from public.games g where not public._v27_is_test_only_game(g.id) and g.created_at >= v_now - interval '30 days'),
    'users_total', (select count(*) from public.profiles p where not p.is_test_account),
    'users_7d', (select count(*) from public.profiles p where not p.is_test_account and p.created_at >= v_now - interval '7 days'),
    'users_30d', (select count(*) from public.profiles p where not p.is_test_account and p.created_at >= v_now - interval '30 days'),
    'friendships_accepted', (select count(*) from public.friendships f where f.status = 'accepted' and not public._v27_is_test_user(f.requester_id) and not public._v27_is_test_user(f.addressee_id)),
    'friendships_pending', (select count(*) from public.friendships f where f.status = 'pending' and not public._v27_is_test_user(f.requester_id) and not public._v27_is_test_user(f.addressee_id)),
    'groups_total', (select count(*) from public.groups g where not public._v27_is_test_only_group(g.id)),
    'game_requests_total', (select count(*) from public.game_requests r where not public._v27_is_test_user(r.requester_id)),
    'game_requests_new', (select count(*) from public.game_requests r where r.status = 'new' and not public._v27_is_test_user(r.requester_id)),
    'community_variations_total', (select count(*) from public.community_variations cv where not public._v27_is_test_user(cv.author_id)),
    'community_variations_visible', (select count(*) from public.community_variations cv where cv.is_hidden = false and not public._v27_is_test_user(cv.author_id))
  ) into v_totals;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_by_game
  from (
    select
      e.game_key,
      count(*)::bigint as play_count,
      count(*) filter (where e.created_at >= v_now - interval '7 days')::bigint as plays_7d,
      count(*) filter (where e.created_at >= v_now - interval '30 days')::bigint as plays_30d,
      round(avg(e.player_count)::numeric, 1) as avg_players
    from public.game_play_events e
    where not public._v27_is_test_user(e.user_id)
    group by e.game_key
    order by play_count desc, e.game_key asc
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_by_variation
  from (
    select
      e.game_key,
      e.variation_key,
      count(*)::bigint as play_count,
      count(*) filter (where e.created_at >= v_now - interval '7 days')::bigint as plays_7d,
      count(*) filter (where e.created_at >= v_now - interval '30 days')::bigint as plays_30d
    from public.game_play_events e
    where not public._v27_is_test_user(e.user_id)
    group by e.game_key, e.variation_key
    order by play_count desc, e.game_key asc, e.variation_key asc
  ) t;

  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.day, 'YYYY-MM-DD'),
        'play_count', coalesce(c.play_count, 0)::bigint
      )
      order by d.day asc
    ),
    '[]'::jsonb
  )
  into v_daily_30d
  from generate_series(
    (v_now at time zone 'UTC')::date - 29,
    (v_now at time zone 'UTC')::date,
    interval '1 day'
  ) as d(day)
  left join (
    select
      (created_at at time zone 'UTC')::date as day,
      count(*)::bigint as play_count
    from public.game_play_events e
    where e.created_at >= (((v_now at time zone 'UTC')::date - 29)::timestamp at time zone 'UTC')
      and not public._v27_is_test_user(e.user_id)
    group by 1
  ) c on c.day = d.day;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_recent_requests
  from (
    select
      r.id,
      r.game_name,
      r.website_url,
      r.requester_id,
      r.requester_email,
      r.status,
      r.dismissed_at,
      r.created_at,
      r.updated_at
    from public.game_requests r
    where not public._v27_is_test_user(r.requester_id)
    order by r.created_at desc
    limit 50
  ) t;

  select coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  into v_community_variations
  from (
    select
      cv.id,
      cv.game_key,
      cv.slug,
      cv.name,
      cv.tagline,
      cv.differences,
      cv.scoring_overrides,
      cv.author_id,
      cv.author_name,
      cv.is_hidden,
      cv.created_at
    from public.community_variations cv
    where not public._v27_is_test_user(cv.author_id)
    order by cv.created_at desc
    limit 50
  ) t;

  return jsonb_build_object(
    'generated_at', v_now,
    'totals', v_totals,
    'by_game', v_by_game,
    'by_variation', v_by_variation,
    'daily_plays_30d', v_daily_30d,
    'recent_game_requests', v_recent_requests,
    'community_variations', v_community_variations
  );
end;
$$;

revoke all on function public.get_admin_stats() from public;
grant execute on function public.get_admin_stats() to authenticated;

-- -----------------------------------------------------------------------------
-- 4. v25 list functions with the same filters (signatures and row shapes unchanged)
-- -----------------------------------------------------------------------------
create or replace function public.admin_list_users(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_signup text default 'all',
  p_active text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      p.id,
      p.display_name,
      coalesce(p.email, au.email) as email,
      p.friend_code,
      p.created_at as signed_up_at,
      au.last_sign_in_at,
      greatest(au.last_sign_in_at, pl.last_play_at, sg.last_game_at) as last_active_at,
      coalesce(pl.plays, 0)::int as plays,
      coalesce(sg.shared_games, 0)::int as shared_games,
      greatest(coalesce(pl.plays, 0), coalesce(sg.shared_games, 0))::int as games_played,
      coalesce(fr.friend_count, 0)::int as friend_count
    from public.profiles p
    left join auth.users au on au.id = p.id
    left join lateral (
      select count(*) as plays, max(e.created_at) as last_play_at
      from public.game_play_events e where e.user_id = p.id
    ) pl on true
    left join lateral (
      select count(*) as shared_games, max(x.created_at) as last_game_at
      from (
        select g.id, g.created_at from public.games g where g.created_by = p.id
        union
        select g.id, g.created_at from public.game_participants gp
          join public.games g on g.id = gp.game_id where gp.user_id = p.id
      ) x
    ) sg on true
    left join lateral (
      select count(*) as friend_count from public.friendships f
      where f.status = 'accepted' and (f.requester_id = p.id or f.addressee_id = p.id)
    ) fr on true
    where not coalesce(p.is_test_account, false)
      and ($1::text is null
        or p.display_name ilike $1::text or p.email ilike $1::text
        or au.email ilike $1::text or p.friend_code ilike $1::text)
  $q$
  || public._v25_since(p_signup, 'p.created_at')
  || public._v25_since(p_active, 'greatest(au.last_sign_in_at, pl.last_play_at, sg.last_game_at)');

  v_order := public._v25_order(p_sort, p_dir,
    array['display_name','email','signed_up_at','last_sign_in_at','last_active_at','games_played','plays','shared_games','friend_count'],
    'signed_up_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_plays(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_window text default 'all',
  p_game_key text default null,
  p_variation_key text default null,
  p_date date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      e.id,
      e.game_key,
      e.variation_key,
      e.player_count,
      e.user_id,
      p.display_name as user_name,
      coalesce(p.email, au.email) as user_email,
      e.created_at
    from public.game_play_events e
    left join public.profiles p on p.id = e.user_id
    left join auth.users au on au.id = e.user_id
    where not public._v27_is_test_user(e.user_id)
      and ($1::text is null
        or e.game_key ilike $1::text or e.variation_key ilike $1::text
        or p.display_name ilike $1::text or p.email ilike $1::text or au.email ilike $1::text)
  $q$
  || public._v25_since(p_window, 'e.created_at')
  || case when nullif(btrim(coalesce(p_game_key, '')), '') is null then ''
          else format(' and e.game_key = %L ', lower(btrim(p_game_key))) end
  || case when nullif(btrim(coalesce(p_variation_key, '')), '') is null then ''
          else format(' and e.variation_key = %L ', btrim(p_variation_key)) end
  || case when p_date is null then ''
          else format(' and (e.created_at at time zone ''UTC'')::date = %L::date ', p_date) end;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','game_key','variation_key','player_count','user_name','user_email'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_game_requests(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_status text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
  v_status text := lower(coalesce(nullif(btrim(p_status), ''), 'all'));
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_status := case v_status when 'added' then 'built' when 'dismissed' then 'declined' else v_status end;
  if v_status not in ('all', 'new', 'reviewing', 'planned', 'built', 'declined') then
    return jsonb_build_object('ok', false, 'error', 'invalid_status');
  end if;

  v_base := $q$
    select
      r.id,
      r.game_name,
      r.website_url,
      r.requester_id,
      r.requester_email,
      p.display_name as requester_name,
      r.status,
      r.dismissed_at,
      r.created_at,
      r.updated_at
    from public.game_requests r
    left join public.profiles p on p.id = r.requester_id
    where not public._v27_is_test_user(r.requester_id)
      and ($1::text is null
        or r.game_name ilike $1::text or r.website_url ilike $1::text
        or r.requester_email ilike $1::text or p.display_name ilike $1::text)
  $q$
  || case when v_status = 'all' then '' else format(' and r.status = %L ', v_status) end;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','updated_at','game_name','status','requester_email','requester_name'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_friendships(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_status text default 'accepted'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
  v_status text := lower(coalesce(nullif(btrim(p_status), ''), 'accepted'));
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_status not in ('all', 'accepted', 'pending', 'declined') then
    return jsonb_build_object('ok', false, 'error', 'invalid_status');
  end if;

  v_base := $q$
    select
      f.id,
      f.status,
      f.requester_id,
      rp.display_name as requester_name,
      rp.email as requester_email,
      f.addressee_id,
      ap.display_name as addressee_name,
      ap.email as addressee_email,
      f.created_at,
      f.updated_at
    from public.friendships f
    left join public.profiles rp on rp.id = f.requester_id
    left join public.profiles ap on ap.id = f.addressee_id
    where not public._v27_is_test_user(f.requester_id)
      and not public._v27_is_test_user(f.addressee_id)
      and ($1::text is null
        or rp.display_name ilike $1::text or rp.email ilike $1::text
        or ap.display_name ilike $1::text or ap.email ilike $1::text)
  $q$
  || case when v_status = 'all' then '' else format(' and f.status = %L ', v_status) end;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','updated_at','status','requester_name','addressee_name'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_groups(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      g.id,
      g.name,
      g.created_by,
      o.display_name as owner_name,
      o.email as owner_email,
      (select count(*) from public.group_members m where m.group_id = g.id)::int as member_count,
      (select count(*) from public.games gm where gm.group_id = g.id)::int as games_count,
      to_jsonb(coalesce(g.guest_names, '{}'::text[])) as guest_names,
      g.created_at
    from public.groups g
    left join public.profiles o on o.id = g.created_by
    where not public._v27_is_test_only_group(g.id)
      and ($1::text is null
        or g.name ilike $1::text or o.display_name ilike $1::text or o.email ilike $1::text
        or exists (select 1 from unnest(coalesce(g.guest_names, '{}'::text[])) gn where gn ilike $1::text))
  $q$;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','name','owner_name','member_count','games_count'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_game_breakdown(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      e.game_key,
      count(*)::bigint as play_count,
      count(*) filter (where e.created_at >= now() - interval '7 days')::bigint as plays_7d,
      count(*) filter (where e.created_at >= now() - interval '30 days')::bigint as plays_30d,
      round(avg(e.player_count)::numeric, 1) as avg_players,
      count(distinct e.user_id)::bigint as unique_players,
      min(e.created_at) as first_played_at,
      max(e.created_at) as last_played_at
    from public.game_play_events e
    where not public._v27_is_test_user(e.user_id)
      and ($1::text is null or e.game_key ilike $1::text)
    group by e.game_key
  $q$;

  v_order := public._v25_order(p_sort, p_dir,
    array['game_key','play_count','plays_7d','plays_30d','avg_players','unique_players','first_played_at','last_played_at'],
    'play_count', 'desc', 'game_key asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_variation_breakdown(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_game_key text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      e.game_key,
      e.variation_key,
      count(*)::bigint as play_count,
      count(*) filter (where e.created_at >= now() - interval '7 days')::bigint as plays_7d,
      count(*) filter (where e.created_at >= now() - interval '30 days')::bigint as plays_30d,
      round(avg(e.player_count)::numeric, 1) as avg_players,
      max(e.created_at) as last_played_at
    from public.game_play_events e
    where not public._v27_is_test_user(e.user_id)
      and ($1::text is null or e.game_key ilike $1::text or e.variation_key ilike $1::text)
  $q$
  || case when nullif(btrim(coalesce(p_game_key, '')), '') is null then ''
          else format(' and e.game_key = %L ', lower(btrim(p_game_key))) end
  || ' group by e.game_key, e.variation_key ';

  v_order := public._v25_order(p_sort, p_dir,
    array['game_key','variation_key','play_count','plays_7d','plays_30d','avg_players','last_played_at'],
    'play_count', 'desc', 'game_key asc, variation_key asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_daily_plays(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_days int default 30
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
  v_days int := least(greatest(coalesce(p_days, 30), 1), 365);
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := format($q$
    select
      to_char(d.day, 'YYYY-MM-DD') as "date",
      coalesce(c.play_count, 0)::bigint as play_count,
      coalesce(c.unique_players, 0)::bigint as unique_players
    from generate_series(
      (now() at time zone 'UTC')::date - %1$s,
      (now() at time zone 'UTC')::date,
      interval '1 day'
    ) as d(day)
    left join (
      select (created_at at time zone 'UTC')::date as day,
             count(*)::bigint as play_count,
             count(distinct user_id)::bigint as unique_players
      from public.game_play_events e
      where e.created_at >= (((now() at time zone 'UTC')::date - %1$s)::timestamp at time zone 'UTC')
        and not public._v27_is_test_user(e.user_id)
      group by 1
    ) c on c.day = d.day
    where ($1::text is null or to_char(d.day, 'YYYY-MM-DD') ilike $1::text)
  $q$, v_days - 1);

  v_order := public._v25_order(p_sort, p_dir,
    array['date','play_count','unique_players'], 'date', 'desc', '"date" asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_shared_games(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_window text default 'all',
  p_game_type text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_base := $q$
    select
      g.id,
      g.client_game_id,
      g.game_type,
      g.version,
      g.target,
      g.winner,
      g.created_by,
      cp.display_name as creator_name,
      cp.email as creator_email,
      g.group_id,
      gr.name as group_name,
      (select count(*) from public.game_participants x where x.game_id = g.id)::int as participant_count,
      (select count(*) from public.game_participants x where x.game_id = g.id and x.user_id is not null)::int as linked_count,
      g.started_at,
      g.ended_at,
      g.created_at
    from public.games g
    left join public.profiles cp on cp.id = g.created_by
    left join public.groups gr on gr.id = g.group_id
    where not public._v27_is_test_only_game(g.id)
      and ($1::text is null
        or g.game_type ilike $1::text or g.winner ilike $1::text
        or cp.display_name ilike $1::text or cp.email ilike $1::text
        or exists (select 1 from public.game_participants x where x.game_id = g.id and x.display_name ilike $1::text))
  $q$
  || public._v25_since(p_window, 'g.created_at')
  || case when nullif(btrim(coalesce(p_game_type, '')), '') is null then ''
          else format(' and g.game_type = %L ', btrim(p_game_type)) end;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','ended_at','game_type','winner','creator_name','participant_count','linked_count'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

create or replace function public.admin_list_community_variations(
  p_search text default null,
  p_limit int default 50,
  p_offset int default 0,
  p_sort text default null,
  p_dir text default null,
  p_visibility text default 'all'
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $fn$
declare
  v_base text;
  v_order text;
  v_vis text := lower(coalesce(nullif(btrim(p_visibility), ''), 'all'));
begin
  if not public.is_admin() then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_vis not in ('all', 'visible', 'hidden') then
    return jsonb_build_object('ok', false, 'error', 'invalid_visibility');
  end if;

  v_base := $q$
    select
      cv.id,
      cv.game_key,
      cv.slug,
      cv.name,
      cv.tagline,
      cv.differences,
      jsonb_array_length(cv.differences)::int as differences_count,
      cv.scoring_overrides,
      cv.author_id,
      cv.author_name,
      ap.email as author_email,
      cv.is_hidden,
      cv.created_at
    from public.community_variations cv
    left join public.profiles ap on ap.id = cv.author_id
    where not public._v27_is_test_user(cv.author_id)
      and ($1::text is null
        or cv.name ilike $1::text or cv.game_key ilike $1::text or cv.slug ilike $1::text
        or cv.tagline ilike $1::text or cv.author_name ilike $1::text or ap.email ilike $1::text)
  $q$
  || case v_vis when 'visible' then ' and cv.is_hidden = false ' when 'hidden' then ' and cv.is_hidden = true ' else '' end;

  v_order := public._v25_order(p_sort, p_dir,
    array['created_at','name','game_key','author_name','is_hidden','differences_count'],
    'created_at', 'desc', 'id asc');

  return public._v25_page(v_base, v_order, public._v25_like(p_search), p_limit, p_offset);
end;
$fn$;

-- Grants (signatures unchanged; is_admin() still enforced inside)
revoke all on function public.admin_list_users(text, int, int, text, text, text, text) from public, anon;
revoke all on function public.admin_list_plays(text, int, int, text, text, text, text, text, date) from public, anon;
revoke all on function public.admin_list_game_requests(text, int, int, text, text, text) from public, anon;
revoke all on function public.admin_list_friendships(text, int, int, text, text, text) from public, anon;
revoke all on function public.admin_list_groups(text, int, int, text, text) from public, anon;
revoke all on function public.admin_list_game_breakdown(text, int, int, text, text) from public, anon;
revoke all on function public.admin_list_variation_breakdown(text, int, int, text, text, text) from public, anon;
revoke all on function public.admin_list_daily_plays(text, int, int, text, text, int) from public, anon;
revoke all on function public.admin_list_shared_games(text, int, int, text, text, text, text) from public, anon;
revoke all on function public.admin_list_community_variations(text, int, int, text, text, text) from public, anon;

grant execute on function public.admin_list_users(text, int, int, text, text, text, text) to authenticated;
grant execute on function public.admin_list_plays(text, int, int, text, text, text, text, text, date) to authenticated;
grant execute on function public.admin_list_game_requests(text, int, int, text, text, text) to authenticated;
grant execute on function public.admin_list_friendships(text, int, int, text, text, text) to authenticated;
grant execute on function public.admin_list_groups(text, int, int, text, text) to authenticated;
grant execute on function public.admin_list_game_breakdown(text, int, int, text, text) to authenticated;
grant execute on function public.admin_list_variation_breakdown(text, int, int, text, text, text) to authenticated;
grant execute on function public.admin_list_daily_plays(text, int, int, text, text, int) to authenticated;
grant execute on function public.admin_list_shared_games(text, int, int, text, text, text, text) to authenticated;
grant execute on function public.admin_list_community_variations(text, int, int, text, text, text) to authenticated;

notify pgrst, 'reload schema';
