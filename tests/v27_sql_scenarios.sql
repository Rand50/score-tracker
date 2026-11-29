\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v27 test-account exclusion scenarios.
-- Prereq: stub + social + v20 + v22 + v24 + v24.1 + v25 + v26 + v27 applied.
-- Each check prints "PASS: ..." or "FAIL: ..."; tests/run_v27_sql.sh counts them.
-- =============================================================================

create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;

create or replace function pg_temp.as_user(p uuid, p_email text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text,''), false);
  perform set_config('request.jwt.claim.role', case when p is null then 'anon' else 'authenticated' end, false);
  perform set_config('request.jwt.claims', case when p is null then '{}' else json_build_object('sub',p,'email',p_email,'role','authenticated')::text end, false);
end $$;

create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ' ' || sqlerrm || ']';
end $$;

-- ------------------------------------------------------------------ schema
select pg_temp.chk('is_test_account column exists default false',
  exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='profiles' and column_name='is_test_account'
      and data_type='boolean' and is_nullable='NO' and column_default ilike '%false%'
  ));

-- ------------------------------------------------------------------ seed (superuser)
insert into auth.users (id, email, created_at, last_sign_in_at) values
 ('00000000-0000-0000-0000-00000000000a','randw50@gmail.com', now() - interval '60 days', now() - interval '1 hour'),
 ('00000000-0000-0000-0000-00000000000b','audrey.w@example.com', now() - interval '20 days', now() - interval '2 days'),
 ('00000000-0000-0000-0000-0000000000aa','qa-test@tallyit.fun', now() - interval '1 day', now() - interval '1 hour');
insert into public.profiles (id, display_name, email, friend_code, created_at) values
 ('00000000-0000-0000-0000-00000000000a','Rand Wilkinson','randw50@gmail.com','RAND-0001', now() - interval '60 days'),
 ('00000000-0000-0000-0000-00000000000b','Audrey','audrey.w@example.com','AUDR-0002', now() - interval '20 days'),
 ('00000000-0000-0000-0000-0000000000aa','QA Test','qa-test@tallyit.fun','QATS-0003', now() - interval '1 day')
on conflict (id) do update set display_name=excluded.display_name, email=excluded.email, friend_code=excluded.friend_code, created_at=excluded.created_at;

update public.profiles
   set is_test_account = true
 where id = '00000000-0000-0000-0000-0000000000aa';

select pg_temp.chk('new profiles default is_test_account=false; QA flagged',
  (select is_test_account from public.profiles where id='00000000-0000-0000-0000-00000000000a') = false
  and (select is_test_account from public.profiles where id='00000000-0000-0000-0000-00000000000b') = false
  and (select is_test_account from public.profiles where id='00000000-0000-0000-0000-0000000000aa') = true);

-- real friendship + test-involved + test-only
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b','accepted'),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000000b','accepted'),
 ('00000000-0000-0000-0000-0000000000aa','00000000-0000-0000-0000-00000000000a','pending');

insert into public.groups (id, name, created_by, guest_names) values
 ('aaaaaaaa-0000-0000-0000-000000000001','Game Night','00000000-0000-0000-0000-00000000000a','{}'),
 ('aaaaaaaa-0000-0000-0000-000000000009','QA Lab','00000000-0000-0000-0000-0000000000aa','{}');
insert into public.group_members (group_id, user_id, role) values
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000a','owner'),
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000b','member'),
 ('aaaaaaaa-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000aa','owner')
on conflict do nothing;

-- games: real, test-only, mixed (test creator + real linked player)
insert into public.games (id, client_game_id, created_by, group_id, game_type, winner, payload, created_at, ended_at) values
 ('11111111-1111-1111-1111-111111111111','g_real','00000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001','catan','Rand','{}', now() - interval '2 days', now() - interval '2 days'),
 ('22222222-2222-2222-2222-222222222222','g_test_only','00000000-0000-0000-0000-0000000000aa',null,'nertz','QA Test','{}', now() - interval '1 day', now() - interval '1 day'),
 ('33333333-3333-3333-3333-333333333333','g_mixed','00000000-0000-0000-0000-0000000000aa',null,'flip7','Audrey','{}', now() - interval '3 days', now() - interval '3 days');
delete from public.game_participants;
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','Rand',10,true,0),
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000b','Audrey',8,false,1),
 ('22222222-2222-2222-2222-222222222222','00000000-0000-0000-0000-0000000000aa','QA Test',50,true,0),
 ('22222222-2222-2222-2222-222222222222',null,'Guest',20,false,1),
 ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-0000000000aa','QA Test',12,false,0),
 ('33333333-3333-3333-3333-333333333333','00000000-0000-0000-0000-00000000000b','Audrey',21,true,1);

insert into public.game_play_events (game_key, variation_key, player_count, user_id, created_at) values
 ('catan','standard',4,'00000000-0000-0000-0000-00000000000a', now() - interval '1 day'),
 ('catan','standard',3,'00000000-0000-0000-0000-00000000000b', now() - interval '2 days'),
 ('nertz','standard',2,null, now() - interval '3 days'),
 ('nertz','teams',2,'00000000-0000-0000-0000-0000000000aa', now() - interval '1 hour'),
 ('flip7','standard',3,'00000000-0000-0000-0000-0000000000aa', now() - interval '40 days');

insert into public.game_requests (game_name, website_url, requester_id, requester_email, status, created_at, updated_at) values
 ('Wingspan',null,'00000000-0000-0000-0000-00000000000b','audrey.w@example.com','new', now() - interval '1 day', now() - interval '1 day'),
 ('QA Fake Game',null,'00000000-0000-0000-0000-0000000000aa','qa-test@tallyit.fun','new', now() - interval '2 hours', now() - interval '2 hours');

insert into public.community_variations (game_key, slug, name, tagline, differences, author_id, author_name, is_hidden, created_at) values
 ('catan','fast-catan','Fast Catan','Win at 8','["8 points to win"]','00000000-0000-0000-0000-00000000000b','Audrey', false, now() - interval '2 days'),
 ('nertz','qa-nertz','QA Nertz',null,'[]','00000000-0000-0000-0000-0000000000aa','QA Test', false, now() - interval '1 hour');

select pg_temp.chk('helpers: test user / test-only game / mixed game kept',
  public._v27_is_test_user('00000000-0000-0000-0000-0000000000aa')
  and not public._v27_is_test_user('00000000-0000-0000-0000-00000000000a')
  and not public._v27_is_test_user(null)
  and public._v27_is_test_only_game('22222222-2222-2222-2222-222222222222')
  and not public._v27_is_test_only_game('33333333-3333-3333-3333-333333333333')
  and not public._v27_is_test_only_game('11111111-1111-1111-1111-111111111111')
  and public._v27_is_test_only_group('aaaaaaaa-0000-0000-0000-000000000009')
  and not public._v27_is_test_only_group('aaaaaaaa-0000-0000-0000-000000000001'));

-- raw table counts (unfiltered) for "data not deleted" later
select count(*) as raw_users from public.profiles \gset
select count(*) as raw_plays from public.game_play_events \gset
select count(*) as raw_games from public.games \gset
select count(*) as raw_req from public.game_requests \gset
select count(*) as raw_cv from public.community_variations \gset

-- ------------------------------------------------------------------ admin lists
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a','randw50@gmail.com');
set role authenticated;
select public.get_admin_stats() as stats \gset
select public.admin_list_users() as u_all \gset
select public.admin_list_users(p_signup => '7d') as u_7d \gset
select public.admin_list_users(p_signup => '30d') as u_30d \gset
select public.admin_list_plays() as p_all \gset
select public.admin_list_plays(p_window => '7d') as p_7d \gset
select public.admin_list_plays(p_window => '30d') as p_30d \gset
select public.admin_list_game_requests() as r_all \gset
select public.admin_list_game_requests(p_status => 'new') as r_new \gset
select public.admin_list_friendships() as f_acc \gset
select public.admin_list_friendships(p_status => 'pending') as f_pend \gset
select public.admin_list_friendships(p_status => 'all') as f_all \gset
select public.admin_list_groups() as grp \gset
select public.admin_list_game_breakdown() as gb \gset
select public.admin_list_variation_breakdown() as vb \gset
select public.admin_list_daily_plays() as dp \gset
select public.admin_list_shared_games() as sg_all \gset
select public.admin_list_shared_games(p_window => '7d') as sg_7d \gset
select public.admin_list_community_variations() as cv_all \gset
select public.admin_get_shared_game('22222222-2222-2222-2222-222222222222') as g_test \gset
reset role;

\echo '--- exclusion + reconciliation'
select pg_temp.chk('users_total excludes the test account (2, not 3)',
  (:'u_all'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'users_total')::int
  and (:'u_all'::jsonb->>'total')::int = 2
  and not exists (select 1 from jsonb_array_elements(:'u_all'::jsonb->'rows') r where r->>'email' = 'qa-test@tallyit.fun'));
select pg_temp.chk('users_7d = 0 (only test signed up in 7d)',
  (:'u_7d'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'users_7d')::int
  and (:'u_7d'::jsonb->>'total')::int = 0);
select pg_temp.chk('users_30d = 1 (Audrey only)',
  (:'u_30d'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'users_30d')::int
  and (:'u_30d'::jsonb->>'total')::int = 1);
select pg_temp.chk('plays exclude test-user events, keep guest + real (3, not 5)',
  (:'p_all'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'total_plays')::int
  and (:'p_all'::jsonb->>'total')::int = 3
  and not exists (select 1 from jsonb_array_elements(:'p_all'::jsonb->'rows') r where r->>'user_email' = 'qa-test@tallyit.fun'));
select pg_temp.chk('plays 7d / 30d exclude the old and recent test events',
  (:'p_7d'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'plays_7d')::int
  and (:'p_30d'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'plays_30d')::int
  and (:'p_7d'::jsonb->>'total')::int = 3
  and (:'p_30d'::jsonb->>'total')::int = 3);
select pg_temp.chk('shared games keep real + mixed, drop test-only (2)',
  (:'sg_all'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'shared_games_total')::int
  and (:'sg_all'::jsonb->>'total')::int = 2
  and exists (select 1 from jsonb_array_elements(:'sg_all'::jsonb->'rows') r where r->>'client_game_id' = 'g_real')
  and exists (select 1 from jsonb_array_elements(:'sg_all'::jsonb->'rows') r where r->>'client_game_id' = 'g_mixed')
  and not exists (select 1 from jsonb_array_elements(:'sg_all'::jsonb->'rows') r where r->>'client_game_id' = 'g_test_only'));
select pg_temp.chk('shared games 7d includes mixed+real+not test-only',
  (:'sg_7d'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'shared_games_7d')::int
  and (:'sg_7d'::jsonb->>'total')::int = 2);
select pg_temp.chk('admin_get_shared_game still returns the test-only game by id',
  (:'g_test'::jsonb->>'ok') = 'true'
  and (:'g_test'::jsonb->'game'->>'id') = '22222222-2222-2222-2222-222222222222');
select pg_temp.chk('friendships: only the real accepted pair is counted',
  (:'f_acc'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'friendships_accepted')::int
  and (:'f_acc'::jsonb->>'total')::int = 1
  and (:'f_pend'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'friendships_pending')::int
  and (:'f_pend'::jsonb->>'total')::int = 0
  and (:'f_all'::jsonb->>'total')::int = 1);
select pg_temp.chk('groups: QA Lab excluded, Game Night kept',
  (:'grp'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'groups_total')::int
  and (:'grp'::jsonb->>'total')::int = 1
  and (:'grp'::jsonb->'rows'->0->>'name') = 'Game Night');
select pg_temp.chk('game_requests exclude the QA request (1 remaining, still new)',
  (:'r_all'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'game_requests_total')::int
  and (:'r_all'::jsonb->>'total')::int = 1
  and (:'r_new'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'game_requests_new')::int
  and (:'r_new'::jsonb->>'total')::int = 1
  and (:'r_all'::jsonb->'rows'->0->>'game_name') = 'Wingspan');
select pg_temp.chk('community variations exclude QA Nertz',
  (:'cv_all'::jsonb->>'total')::int = (:'stats'::jsonb->'totals'->>'community_variations_total')::int
  and (:'cv_all'::jsonb->>'total')::int = 1
  and (:'stats'::jsonb->'totals'->>'community_variations_visible')::int = 1
  and (:'cv_all'::jsonb->'rows'->0->>'slug') = 'fast-catan');
select pg_temp.chk('game breakdown play_count sums to filtered total_plays and matches by_game',
  (select sum((r->>'play_count')::int) from jsonb_array_elements(:'gb'::jsonb->'rows') r) = (:'stats'::jsonb->'totals'->>'total_plays')::int
  and (select jsonb_agg(jsonb_build_array(r->>'game_key', (r->>'play_count')::int)) from jsonb_array_elements(:'gb'::jsonb->'rows') r)
    = (select jsonb_agg(jsonb_build_array(r->>'game_key', (r->>'play_count')::int)) from jsonb_array_elements(:'stats'::jsonb->'by_game') r)
  and not exists (select 1 from jsonb_array_elements(:'gb'::jsonb->'rows') r where r->>'game_key' = 'flip7'));
select pg_temp.chk('variation breakdown matches by_variation and omits test-only keys',
  (select jsonb_agg(jsonb_build_array(r->>'game_key', r->>'variation_key', (r->>'play_count')::int)) from jsonb_array_elements(:'vb'::jsonb->'rows') r)
    = (select jsonb_agg(jsonb_build_array(r->>'game_key', r->>'variation_key', (r->>'play_count')::int)) from jsonb_array_elements(:'stats'::jsonb->'by_variation') r)
  and not exists (select 1 from jsonb_array_elements(:'vb'::jsonb->'rows') r where r->>'game_key' in ('flip7','nertz') and r->>'variation_key' = 'teams'));
select pg_temp.chk('daily plays (30 rows) matches daily_plays_30d and ignores the test play today',
  (:'dp'::jsonb->>'total')::int = 30
  and (select jsonb_agg(jsonb_build_array(r->>'date', (r->>'play_count')::int) order by r->>'date') from jsonb_array_elements(:'dp'::jsonb->'rows') r)
    = (select jsonb_agg(jsonb_build_array(r->>'date', (r->>'play_count')::int) order by r->>'date') from jsonb_array_elements(:'stats'::jsonb->'daily_plays_30d') r)
  and (select (r->>'play_count')::int from jsonb_array_elements(:'dp'::jsonb->'rows') r
        where r->>'date' = to_char((now() at time zone 'UTC')::date, 'YYYY-MM-DD')) = 0);

\echo '--- flag protection and authz'
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b','audrey.w@example.com');
set role authenticated;
select pg_temp.expect_err('non-admin cannot get_admin_stats', 'select public.get_admin_stats()', '42501');
select pg_temp.expect_err('non-admin cannot admin_list_users', 'select public.admin_list_users()', '42501');
select pg_temp.expect_err('non-admin cannot set is_test_account on self',
  'update public.profiles set is_test_account = true where id = ''00000000-0000-0000-0000-00000000000b''',
  '42501');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000aa','qa-test@tallyit.fun');
set role authenticated;
select pg_temp.expect_err('test account is not admin', 'select public.get_admin_stats()', '42501');
select pg_temp.expect_err('test account cannot clear its own flag',
  'update public.profiles set is_test_account = false where id = ''00000000-0000-0000-0000-0000000000aa''',
  '42501');
reset role;

-- clear JWT and confirm postgres can still update the flag
select pg_temp.as_user(null, null);
update public.profiles set is_test_account = true where id = '00000000-0000-0000-0000-0000000000aa';
select pg_temp.chk('superuser can still set the flag with no JWT',
  (select is_test_account from public.profiles where id='00000000-0000-0000-0000-0000000000aa'));

\echo '--- underlying data unchanged by the filtered reads'
select pg_temp.chk('raw profile/play/game/request/variation counts unchanged',
  (select count(*) from public.profiles) = :'raw_users'::bigint
  and (select count(*) from public.game_play_events) = :'raw_plays'::bigint
  and (select count(*) from public.games) = :'raw_games'::bigint
  and (select count(*) from public.game_requests) = :'raw_req'::bigint
  and (select count(*) from public.community_variations) = :'raw_cv'::bigint
  and :'raw_users'::bigint = 3 and :'raw_plays'::bigint = 5 and :'raw_games'::bigint = 3);
