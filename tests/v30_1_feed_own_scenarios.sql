\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v30.1: Friends Feed shows the viewer's own posted games (Rand 2026-12-02, STM-40).
-- Rule: posted AND (viewer recorded it OR an accepted friend recorded it OR an accepted friend has a LIVE seat).
-- Own database (tests/run_v30_sql.sh applies v30 + v30.1 first; runs as authenticator with pg-safeupdate under SAFEUPDATE=1).
-- Uma = viewer. Accepted friends: Ava, Bo. Pen = pending. Nia = declined. Dee = stranger. Gil = shares a group.
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims', case when p is null then '{}' else
    jsonb_build_object('sub', p, 'role', 'authenticated')::text end, false);
end $$;
create or replace function pg_temp.u(p_name text) returns uuid language sql as $$
  select id from public.profiles where display_name = p_name $$;

insert into auth.users (id, email, last_sign_in_at)
select ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid, lower(n) || '@example.com', now()
  from unnest(array['Uma','Ava','Bo','Pen','Nia','Dee','Gil']) with ordinality as t(n, i);
insert into public.profiles (id, display_name, email, friend_code)
select ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid, n, lower(n) || '@example.com', upper(rpad(n, 4, 'X')) || '-' || lpad(i::text, 4, '0')
  from unnest(array['Uma','Ava','Bo','Pen','Nia','Dee','Gil']) with ordinality as t(n, i)
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;
select pg_temp.u('Uma') as "UMA" \gset
insert into public.friendships (requester_id, addressee_id, status)
select pg_temp.u('Uma'), pg_temp.u('Ava'), 'accepted'
union all select pg_temp.u('Bo'), pg_temp.u('Uma'), 'accepted'
union all select pg_temp.u('Pen'), pg_temp.u('Uma'), 'pending'
union all select pg_temp.u('Nia'), pg_temp.u('Uma'), 'declined';
insert into public.groups (id, name, created_by) values ('99999999-0000-0000-0000-000000000021','Wed', pg_temp.u('Gil'));
insert into public.group_members (group_id, user_id, role) values
 ('99999999-0000-0000-0000-000000000021', pg_temp.u('Gil'), 'owner'), ('99999999-0000-0000-0000-000000000021', pg_temp.u('Uma'), 'member');

create temp table seed (n int, rec text, posted boolean, grp uuid, at timestamptz);
insert into seed values
 ( 1,'Uma', true,  null, '2026-11-20 10:00+00'),  -- O1 own posted, no friend involved                  -> in, is_mine
 ( 2,'Uma', false, null, null),                   -- O2 own unposted                                   -> out
 ( 3,'Ava', true,  null, '2026-11-20 12:00+00'),  -- O3 friend recorded                                -> in, not mine
 ( 4,'Uma', true,  null, '2026-11-20 13:00+00'),  -- O4 own posted AND Ava (friend) has a live seat    -> once, mine
 ( 5,'Ava', true,  null, '2026-11-20 14:00+00'),  -- O5 friend recorded AND Uma sat in it              -> once, not mine
 ( 6,'Pen', true,  null, '2026-11-20 15:00+00'),  -- O6 pending friend recorded                        -> out
 ( 7,'Nia', true,  null, '2026-11-20 16:00+00'),  -- O7 declined recorded                              -> out
 ( 8,'Dee', true,  null, '2026-11-20 17:00+00'),  -- O8 stranger recorded, Bo's seat deleted           -> out
 ( 9,'Dee', true,  null, '2026-11-20 18:00+00'),  -- O9 stranger recorded, Bo live seat                -> in, via Bo
 (10,'Gil', true,  '99999999-0000-0000-0000-000000000021', '2026-11-20 19:00+00'), -- O10 group only     -> out
 (11,'Dee', true,  null, '2026-11-20 20:00+00'),  -- O11 stranger recorded, Uma sat in it, no friend   -> out (own seat alone never qualifies)
 (12,'Uma', true,  null, '2026-11-20 21:00+00'),  -- O12 own posted with a note and photo              -> in, excerpt
 (13,'Dee', true,  null, '2026-11-20 22:00+00');  -- O13 stranger recorded, Pen (pending) sat in it    -> out
-- paging load: Uma 40 own, Ava 40 friend; pairs share posted_at (ties broken by id)
insert into seed select 100 + i, 'Uma', true, null, '2026-11-01 00:00+00'::timestamptz + make_interval(mins => i / 2) from generate_series(1, 40) i;
insert into seed select 200 + i, 'Ava', true, null, '2026-11-01 00:00+00'::timestamptz + make_interval(mins => i / 2) from generate_series(1, 40) i;
insert into public.games (id, client_game_id, created_by, group_id, game_type, winner, ended_at, is_posted)
select ('dddddddd-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'o' || n, pg_temp.u(rec), grp, 'catan', rec, coalesce(at, '2026-11-19'), posted from seed;
do $$ begin
  perform set_config('tallyit.v30_post', 'on', true);
  update public.games g set posted_at = s.at from seed s
   where g.id = ('dddddddd-0000-0000-0000-' || lpad(s.n::text, 12, '0'))::uuid and s.posted;
end $$;
create or replace function pg_temp.g(n int) returns uuid language sql as $$ select ('dddddddd-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select pg_temp.g(n), pg_temp.u(rec), rec, 10, true, 0 from seed;
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order, deleted_at) values
 (pg_temp.g(4),  pg_temp.u('Ava'), 'Ava', 3, false, 1, null),
 (pg_temp.g(5),  pg_temp.u('Uma'), 'Uma', 3, false, 1, null),
 (pg_temp.g(8),  null,             'Bo',  3, false, 1, now()),
 (pg_temp.g(9),  pg_temp.u('Bo'),  'Bo',  3, false, 1, null),
 (pg_temp.g(11), pg_temp.u('Uma'), 'Uma', 3, false, 1, null),
 (pg_temp.g(13), pg_temp.u('Pen'), 'Pen', 3, false, 1, null);
insert into public.game_notes (game_id, author_id, note, photo_path, thumb_path) values
 (pg_temp.g(12), pg_temp.u('Uma'), 'Own game note',
  pg_temp.g(12) || '/11111111-1111-4111-8111-111111111111.webp', pg_temp.g(12) || '/22222222-2222-4222-8222-222222222222.jpg');

-- paged read of the whole feed
create or replace function pg_temp.feed_ids(p_uid uuid, p_limit int default 7) returns uuid[] language plpgsql as $$
declare r jsonb; acc uuid[] := '{}'; c_at timestamptz; c_id uuid; i int := 0;
begin
  perform pg_temp.as_user(p_uid);
  loop
    r := public.list_feed_games(c_at, c_id, p_limit);
    if not (r->>'ok')::boolean then raise exception 'feed failed %', r; end if;
    acc := acc || coalesce((select array_agg((x->>'game_id')::uuid order by o) from jsonb_array_elements(r->'games') with ordinality e(x, o)), '{}');
    exit when r->'next_cursor' = 'null'::jsonb or r->'next_cursor' is null;
    c_at := (r->'next_cursor'->>'posted_at')::timestamptz; c_id := (r->'next_cursor'->>'id')::uuid;
    i := i + 1; if i > 400 then raise exception 'cursor loop'; end if;
  end loop;
  return acc;
end $$;
-- oracle written straight from the rule, independent of the function's source structure
create or replace function pg_temp.expected_ids(p_uid uuid) returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform pg_temp.as_user(null);
  select coalesce(array_agg(g.id order by g.posted_at desc, g.id desc), '{}') into v from public.games g
   where g.is_posted
     and (g.created_by = p_uid
          or exists (select 1 from public.friendships f where f.status = 'accepted'
                      and ((f.requester_id = p_uid and f.addressee_id = g.created_by) or (f.addressee_id = p_uid and f.requester_id = g.created_by)))
          or exists (select 1 from public.game_participants gp join public.friendships f on f.status = 'accepted'
                      and ((f.requester_id = p_uid and f.addressee_id = gp.user_id) or (f.addressee_id = p_uid and f.requester_id = gp.user_id))
                      where gp.game_id = g.id and gp.user_id is not null and gp.deleted_at is null));
  return v;
end $$;
create or replace function pg_temp.oracle_all() returns text language plpgsql as $$
declare p record; bad text := '';
begin
  for p in select id, display_name from public.profiles loop
    if pg_temp.feed_ids(p.id) is distinct from pg_temp.expected_ids(p.id) then bad := bad || p.display_name || ' '; end if;
    perform pg_temp.as_user(p.id);
    if exists (select 1 from unnest(pg_temp.feed_ids(p.id)) x where not public._v30_can_view_game_note(x, p.id)) then
      bad := bad || p.display_name || '(not viewable) ';
    end if;
  end loop;
  perform pg_temp.as_user(null);
  return bad;
end $$;

select pg_temp.chk('M1 oracle: every caller, paged feed (limit 7) = posted AND (own OR friend recorded OR friend live seat), same order, no gaps or duplicates; every item passes can_view'
  || coalesce(' mismatch: ' || nullif(pg_temp.oracle_all(), ''), ''), pg_temp.oracle_all() = '');

select pg_temp.as_user(:'UMA');
create temp table f as select pg_temp.feed_ids(:'UMA') ids;
select pg_temp.chk('A1 own posted game O1 shown (no friend involved)', (select pg_temp.g(1) = any(ids) from f));
select pg_temp.chk('A2 own unposted game O2 hidden', not (select pg_temp.g(2) = any(ids) from f));
select pg_temp.chk('A3 friend''s posted game O3 and friend-recorded O5 shown',
  (select ids @> array[pg_temp.g(3), pg_temp.g(5)] from f));
select pg_temp.chk('A4 hidden: pending friend (O6), declined (O7), deleted friend seat (O8), group-only (O10), own seat only (O11), pending friend seat (O13)',
  not (select ids && array[pg_temp.g(6), pg_temp.g(7), pg_temp.g(8), pg_temp.g(10), pg_temp.g(11), pg_temp.g(13)] from f));
select pg_temp.chk('A5 stranger-recorded game with a live friend seat (O9) shown',
  (select pg_temp.g(9) = any(ids) from f));
select pg_temp.chk('A6 a game that is both own and has a friend seat (O4) appears once; friend-recorded with own seat (O5) once',
  (select (select count(*) from unnest(ids) x where x = pg_temp.g(4)) = 1 and (select count(*) from unnest(ids) x where x = pg_temp.g(5)) = 1 from f));
select pg_temp.chk('A7 total = O1,O3,O4,O5,O9,O12 + 40 own + 40 Ava = 86, no duplicates',
  (select cardinality(ids) = 86 and cardinality(ids) = (select count(distinct x) from unnest(ids) x) from f));
select pg_temp.chk('A8 paging with limit 1, 7, 20 and 50 gives the same sequence',
  (select pg_temp.feed_ids(:'UMA', 1) = ids and pg_temp.feed_ids(:'UMA', 20) = ids and pg_temp.feed_ids(:'UMA', 50) = ids from f));
select pg_temp.as_user(:'UMA');
select pg_temp.chk('A9 order is posted_at desc, id desc over the whole feed (strict keyset order)',
  (select coalesce(bool_and((a.x->>'posted_at')::timestamptz > (a.nx->>'posted_at')::timestamptz
            or ((a.x->>'posted_at')::timestamptz = (a.nx->>'posted_at')::timestamptz and (a.x->>'game_id')::uuid > (a.nx->>'game_id')::uuid)), true)
     from (select x, lead(x) over (order by o) nx from jsonb_array_elements((public.list_feed_games(null, null, 50))->'games') with ordinality e(x, o)) a
    where a.nx is not null));

-- is_mine and the item shape
create or replace function pg_temp.all_items(p_limit int default 50) returns setof jsonb language plpgsql as $$
declare r jsonb; c_at timestamptz; c_id uuid; i int := 0;
begin
  loop
    r := public.list_feed_games(c_at, c_id, p_limit);
    return query select x from jsonb_array_elements(r->'games') x;
    exit when r->'next_cursor' = 'null'::jsonb or r->'next_cursor' is null;
    c_at := (r->'next_cursor'->>'posted_at')::timestamptz; c_id := (r->'next_cursor'->>'id')::uuid;
    i := i + 1; if i > 400 then raise exception 'cursor loop'; end if;
  end loop;
end $$;
create temp table it as select x from pg_temp.all_items(50) x;
select pg_temp.chk('S1 every item has is_mine, a JSON boolean',
  (select bool_and(jsonb_typeof(x->'is_mine') = 'boolean') from it));
select pg_temp.chk('S2 is_mine true exactly for games Uma recorded (O1, O4, O12, her 40)',
  (select count(*) filter (where (x->>'is_mine')::boolean) = 43
      and bool_and((x->>'is_mine')::boolean = ((x->>'recorder_name') = 'Uma')) from it));
select pg_temp.chk('S3 own O1: is_mine, recorder_is_friend false, via_friend_name null, i_played true',
  (select (x->>'is_mine')::boolean and not (x->>'recorder_is_friend')::boolean and x->'via_friend_name' = 'null'::jsonb and (x->>'i_played')::boolean
     from it where x->>'game_id' = pg_temp.g(1)::text));
select pg_temp.chk('S4 own O4 with Ava''s seat: is_mine, via_friend_name null (no "with X" on your own card)',
  (select (x->>'is_mine')::boolean and x->'via_friend_name' = 'null'::jsonb
     from it where x->>'game_id' = pg_temp.g(4)::text));
select pg_temp.chk('S5 friend O3: is_mine false, recorder_is_friend true; stranger O9: is_mine false, via Bo',
  (select (select not (x->>'is_mine')::boolean and (x->>'recorder_is_friend')::boolean from it where x->>'game_id' = pg_temp.g(3)::text)
      and (select not (x->>'is_mine')::boolean and not (x->>'recorder_is_friend')::boolean and x->>'via_friend_name' = 'Bo' from it where x->>'game_id' = pg_temp.g(9)::text)));
select pg_temp.chk('S6 O12 own: note excerpt, has_photo, jpg thumb all present',
  (select x->>'note_excerpt' = 'Own game note' and (x->>'has_photo')::boolean and x->>'thumb_path' = pg_temp.g(12) || '/22222222-2222-4222-8222-222222222222.jpg'
     from it where x->>'game_id' = pg_temp.g(12)::text));
select pg_temp.chk('S7 for non-own items every v30 field is unchanged: item minus is_mine = _v30_feed_item exactly',
  (select bool_and((x - 'is_mine') = public._v30_feed_item((x->>'game_id')::uuid, :'UMA')) from it where not (x->>'is_mine')::boolean));
select pg_temp.chk('S8 own items differ from _v30_feed_item only in is_mine, recorder_is_friend and via_friend_name (same key set)',
  (select bool_and((select array_agg(k order by k) from jsonb_object_keys(x) k) = (select array_agg(k order by k) from jsonb_object_keys(public._v30_feed_item((x->>'game_id')::uuid, :'UMA') || '{"is_mine":true}') k)
          and (x - 'is_mine' - 'recorder_is_friend' - 'via_friend_name') = (public._v30_feed_item((x->>'game_id')::uuid, :'UMA') - 'recorder_is_friend' - 'via_friend_name'))
     from it where (x->>'is_mine')::boolean));
select pg_temp.chk('S9 no account ids, full note or photo path: no user_id, userId, recorder_id, photo_path, note, can_edit keys',
  (select bool_and(x::text !~ '"(user_id|userId|recorder_id|photo_path|note|can_edit)"') from it));
select pg_temp.chk('S10 envelope unchanged: ok, games, next_cursor{posted_at,id}, no total; limit clamp 1..50, default 20',
  (select r->>'ok' = 'true' and r->'next_cursor' ? 'posted_at' and r->'next_cursor' ? 'id' and not r ? 'total' and jsonb_array_length(r->'games') = 20
     from (select public.list_feed_games() r) q)
  and jsonb_array_length((public.list_feed_games(null, null, 1000))->'games') = 50
  and jsonb_array_length((public.list_feed_games(null, null, 0))->'games') = 1
  and (public.list_feed_games(null, pg_temp.g(1)))->>'error' = 'invalid_input');
select pg_temp.chk('S11 grants: anon cannot execute, authenticated can',
  not has_function_privilege('anon', 'public.list_feed_games(timestamptz,uuid,int)', 'execute')
  and has_function_privilege('authenticated', 'public.list_feed_games(timestamptz,uuid,int)', 'execute'));
select pg_temp.as_user(null);
select pg_temp.chk('S12 not signed in -> not_signed_in', (public.list_feed_games())->>'error' = 'not_signed_in');

-- other viewers
select pg_temp.chk('V1 Ava sees Uma''s posted O1 and O4 with is_mine false, and her own O3 with is_mine true',
  (select bool_and(case when x->>'game_id' in (pg_temp.g(1)::text, pg_temp.g(4)::text) then not (x->>'is_mine')::boolean
                        when x->>'game_id' = pg_temp.g(3)::text then (x->>'is_mine')::boolean else true end)
          and count(*) filter (where x->>'game_id' in (pg_temp.g(1)::text, pg_temp.g(3)::text, pg_temp.g(4)::text)) = 3
     from (select jsonb_array_elements((public.list_feed_games(null, null, 50))->'games') x from (select pg_temp.as_user(pg_temp.u('Ava'))) z) q));
select pg_temp.chk('V2 a stranger (Dee) sees her own posted games and nothing of Uma''s',
  (select pg_temp.feed_ids(pg_temp.u('Dee')) = array(select g.id from public.games g where g.is_posted and g.created_by = pg_temp.u('Dee') order by g.posted_at desc, g.id desc)));
select pg_temp.chk('V3 Pen (pending) sees only her own posted game O6 plus nothing of Uma''s',
  pg_temp.feed_ids(pg_temp.u('Pen')) = array[pg_temp.g(6)]);

-- unpost / re-post of an own game
select pg_temp.as_user(:'UMA');
select pg_temp.chk('R1 Uma unposts O1', (public.set_game_posted(pg_temp.g(1), false))->>'is_posted' = 'false');
select pg_temp.chk('R2 unposted own game leaves the feed', not (pg_temp.g(1) = any(pg_temp.feed_ids(:'UMA'))));
select pg_temp.chk('R3 Uma posts O1 again', (public.set_game_posted(pg_temp.g(1), true))->>'is_posted' = 'true');
select pg_temp.chk('R4 re-posted own game is back at the top, is_mine true',
  (select x->>'game_id' = pg_temp.g(1)::text and (x->>'is_mine')::boolean from (select (public.list_feed_games(null, null, 1))->'games'->0 x) q));
select pg_temp.chk('R5 oracle holds after the re-post', pg_temp.oracle_all() = '');

-- a friend's seat that is deleted stops granting access; unfriending drops friend games but keeps own
select pg_temp.as_user(null);
update public.game_participants set user_id = null, deleted_at = now() where game_id = pg_temp.g(9) and seat_order = 1;
select pg_temp.chk('F1 Bo''s seat in O9 deleted -> O9 hidden; oracle holds',
  not (pg_temp.g(9) = any(pg_temp.feed_ids(:'UMA'))) and pg_temp.oracle_all() = '');
delete from public.friendships where requester_id = pg_temp.u('Uma') and addressee_id = pg_temp.u('Ava');
select pg_temp.chk('F2 unfriending Ava: her O3, O5 and 40 games leave; own O4 (Ava seat) stays once, O1/O12 stay; oracle holds',
  (select ids @> array[pg_temp.g(1), pg_temp.g(4), pg_temp.g(12)] and not ids && array[pg_temp.g(3), pg_temp.g(5)] and cardinality(ids) = 43
     from (select pg_temp.feed_ids(:'UMA') ids) q)
  and pg_temp.oracle_all() = '');
delete from public.friendships where requester_id = pg_temp.u('Bo') and addressee_id = pg_temp.u('Uma');
select pg_temp.chk('F3 Uma''s own games stay visible with no friends at all (Bo unfriended too); oracle holds',
  pg_temp.feed_ids(:'UMA') = array(select g.id from public.games g where g.is_posted and g.created_by = :'UMA' order by g.posted_at desc, g.id desc)
  and pg_temp.oracle_all() = '');
