\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v30 sections 9-10: friends' game summaries, list_friend_games, posting (set_game_posted, is_posted).
-- Runs in its own database (tests/run_v30_sql.sh). Friend access = accepted friend of a player AND posted.
-- Cast: R Rita (recorder), P Pat (player whose friends browse), F Fay (accepted friend of Pat, not in games),
--       N Ned (stranger), Q Quin (pending friend of Pat), M Max (group member, not a player).
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims', case when p is null then '{}' else
    jsonb_build_object('sub', p, 'role', 'authenticated')::text end, false);
end $$;
create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']';
end $$;

insert into auth.users (id, email) values
 ('00000000-0000-0000-0000-0000000000a1','rita@example.com'), ('00000000-0000-0000-0000-0000000000b1','pat@example.com'),
 ('00000000-0000-0000-0000-0000000000c1','fay@example.com'),  ('00000000-0000-0000-0000-0000000000d1','ned@example.com'),
 ('00000000-0000-0000-0000-0000000000e1','quin@example.com'), ('00000000-0000-0000-0000-0000000000f1','max@example.com');
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000000a1','Rita','rita@example.com','RITA-0001'),
 ('00000000-0000-0000-0000-0000000000b1','Pat','pat@example.com','PATT-0002'),
 ('00000000-0000-0000-0000-0000000000c1','Fay','fay@example.com','FAYY-0003'),
 ('00000000-0000-0000-0000-0000000000d1','Ned','ned@example.com','NEDD-0004'),
 ('00000000-0000-0000-0000-0000000000e1','Quin','quin@example.com','QUIN-0005'),
 ('00000000-0000-0000-0000-0000000000f1','Max','max@example.com','MAXX-0006')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000b1','accepted'),
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000b1','pending');
insert into public.groups (id, name, created_by) values ('99999999-0000-0000-0000-000000000001','Board Night','00000000-0000-0000-0000-0000000000a1');
insert into public.group_members (group_id, user_id, role) values
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','owner'),
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000f1','member');

-- H1 Rita's posted game in her group with Pat + a deleted seat, note + photo.  H2 unposted, no note.
-- H3 posted, photo only.  H4 posted, Pat's seat is deleted (not a player), note.
-- H5 UNPOSTED with a note.  H6 posted, no note, with a guest (Gus).
-- 70 more posted games recorded by Pat with notes (paging/limit), two pairs sharing ended_at (tie-break by id).
insert into public.games (id, client_game_id, created_by, group_id, game_type, version, winner, ended_at, is_posted) values
 ('bbbbbbbb-0000-0000-0000-000000000001','h1','00000000-0000-0000-0000-0000000000a1','99999999-0000-0000-0000-000000000001','catan','v2','Rita', '2026-11-30 20:00+00', true),
 ('bbbbbbbb-0000-0000-0000-000000000002','h2','00000000-0000-0000-0000-0000000000a1',null,'hearts',null,'Pat', '2026-11-30 21:00+00', false),
 ('bbbbbbbb-0000-0000-0000-000000000003','h3','00000000-0000-0000-0000-0000000000a1',null,'flip7',null,'Rita', '2026-11-29 21:00+00', true),
 ('bbbbbbbb-0000-0000-0000-000000000004','h4','00000000-0000-0000-0000-0000000000a1',null,'flip7',null,'Rita', '2026-11-28 21:00+00', true),
 ('bbbbbbbb-0000-0000-0000-000000000005','h5','00000000-0000-0000-0000-0000000000a1',null,'hearts',null,'Rita', '2026-11-30 22:00+00', false),
 ('bbbbbbbb-0000-0000-0000-000000000006','h6','00000000-0000-0000-0000-0000000000a1',null,'qwirkle',null,'Gus', '2026-11-27 22:00+00', true);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order, deleted_at) values
 ('bbbbbbbb-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','Rita',10,true,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','Pat',8,false,1,null),
 ('bbbbbbbb-0000-0000-0000-000000000001',null,'Deleted player',5,false,2,now()),
 ('bbbbbbbb-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a1','Rita',3,false,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000b1','Pat',9,true,1,null),
 ('bbbbbbbb-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000a1','Rita',9,true,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000b1','Pat',4,false,1,null),
 ('bbbbbbbb-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000a1','Rita',9,true,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000004',null,'Deleted player',4,false,1,now()),
 ('bbbbbbbb-0000-0000-0000-000000000005','00000000-0000-0000-0000-0000000000a1','Rita',9,true,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000005','00000000-0000-0000-0000-0000000000b1','Pat',4,false,1,null),
 ('bbbbbbbb-0000-0000-0000-000000000006','00000000-0000-0000-0000-0000000000a1','Rita',3,false,0,null),
 ('bbbbbbbb-0000-0000-0000-000000000006','00000000-0000-0000-0000-0000000000b1','Pat',4,false,1,null),
 ('bbbbbbbb-0000-0000-0000-000000000006',null,'Gus',9,true,2,null);
insert into public.games (id, client_game_id, created_by, game_type, winner, ended_at, is_posted)
select ('cccccccc-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, 'p' || i, '00000000-0000-0000-0000-0000000000b1', 'qwirkle', 'Pat',
       '2026-10-01 12:00+00'::timestamptz + make_interval(hours => (case when i in (11,12) then 11 when i in (41,42) then 41 else i end)), true
  from generate_series(1, 70) i;
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select ('cccccccc-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '00000000-0000-0000-0000-0000000000b1', 'Pat', 10, true, 0 from generate_series(1, 70) i;
-- notes (superuser: bypasses the RPC; table checks still apply)
insert into public.game_notes (game_id, author_id, note, photo_path) values
 ('bbbbbbbb-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','Pat almost won','bbbbbbbb-0000-0000-0000-000000000001/11111111-1111-4111-8111-111111111111.webp'),
 ('bbbbbbbb-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000a1',null,'bbbbbbbb-0000-0000-0000-000000000003/33333333-3333-4333-8333-333333333333.jpg'),
 ('bbbbbbbb-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000a1','Seat deleted game',null),
 ('bbbbbbbb-0000-0000-0000-000000000005','00000000-0000-0000-0000-0000000000a1','Unposted note','bbbbbbbb-0000-0000-0000-000000000005/55555555-5555-4555-8555-555555555555.webp');
update public.game_notes set thumb_path = 'bbbbbbbb-0000-0000-0000-000000000005/56565656-5656-4565-8565-565656565656.webp'
 where game_id = 'bbbbbbbb-0000-0000-0000-000000000005';
insert into storage.objects (bucket_id, name, owner_id) values
 ('game-photos','bbbbbbbb-0000-0000-0000-000000000005/56565656-5656-4565-8565-565656565656.webp','00000000-0000-0000-0000-0000000000a1'),
 ('game-photos','bbbbbbbb-0000-0000-0000-000000000001/11111111-1111-4111-8111-111111111111.webp','00000000-0000-0000-0000-0000000000a1'),
 ('game-photos','bbbbbbbb-0000-0000-0000-000000000005/55555555-5555-4555-8555-555555555555.webp','00000000-0000-0000-0000-0000000000a1');
insert into public.game_notes (game_id, author_id, note)
select ('cccccccc-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid, '00000000-0000-0000-0000-0000000000b1', 'Pat note ' || i from generate_series(1, 70) i;

\set PAT '00000000-0000-0000-0000-0000000000b1'
\set H1 'bbbbbbbb-0000-0000-0000-000000000001'
\set H2 'bbbbbbbb-0000-0000-0000-000000000002'

select pg_temp.chk('B0 list_friend_games: anon cannot execute, authenticated can, SECURITY DEFINER',
  not has_function_privilege('anon','public.list_friend_games(uuid,timestamptz,uuid,integer)','execute')
  and has_function_privilege('authenticated','public.list_friend_games(uuid,timestamptz,uuid,integer)','execute')
  and not has_function_privilege('authenticated','public._v30_game_summary(uuid,uuid)','execute')
  and (select prosecdef from pg_proc where proname = 'list_friend_games'));

-- ------------------------------------------------------------------ friend of a player (not in the games)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
create temp table r1 as select public.list_friend_games(:'PAT', null, null, 50) r;
select pg_temp.chk('B1 friend: total = 73 posted (H1, H3, H6 + 70 of Pat''s); H2/H5 (unposted) and H4 (Pat''s seat deleted) absent',
  (select (r->>'total')::int = 73 from r1)
  and not exists (select 1 from r1, jsonb_array_elements(r->'games') g
                   where g->>'game_id' in (:'H2', 'bbbbbbbb-0000-0000-0000-000000000004', 'bbbbbbbb-0000-0000-0000-000000000005')));
select pg_temp.chk('B2 limit 50 returns 50 with a next_cursor', (select jsonb_array_length(r->'games') = 50 and r->'next_cursor' is not null and r->'next_cursor' <> 'null'::jsonb from r1));
select pg_temp.chk('B3 limit cap: 500 -> 50; null -> 10; 0 -> 1',
  jsonb_array_length((public.list_friend_games(:'PAT', null, null, 500))->'games') = 50
  and jsonb_array_length((public.list_friend_games(:'PAT', null, null, null))->'games') = 10
  and jsonb_array_length((public.list_friend_games(:'PAT'))->'games') = 10
  and jsonb_array_length((public.list_friend_games(:'PAT', null, null, 0))->'games') = 1);
select pg_temp.chk('B4 every listed game is posted; newest first',
  (select bool_and((g->>'is_posted')::boolean) from r1, jsonb_array_elements(r->'games') g)
  and (select (r->'games'->0->>'game_id') = :'H1' from r1));
select pg_temp.chk('B4b posted game without a note is listed: flags false, guest name Gus shown',
  (select not (g->>'has_note')::boolean and not (g->>'has_photo')::boolean
          and exists (select 1 from jsonb_array_elements(g->'players') p where p->>'display_name' = 'Gus')
     from r1, jsonb_array_elements(r->'games') g where g->>'game_id' = 'bbbbbbbb-0000-0000-0000-000000000006'));
select pg_temp.chk('B5 H1 row: i_played false, can_edit false, recorder Rita, note + photo, flags right',
  (select g->>'i_played' = 'false' and g->>'can_edit' = 'false' and g->>'recorder_name' = 'Rita'
          and g->>'recorder_id' = '00000000-0000-0000-0000-0000000000a1' and g->>'note' = 'Pat almost won'
          and (g->>'has_note')::boolean and (g->>'has_photo')::boolean and g->>'winner_name' = 'Rita'
          and g->>'game_type' = 'catan' and g->>'version' = 'v2' and g ? 'note_updated_at' and g ? 'thumb_path'
     from r1, jsonb_array_elements(r->'games') g where g->>'game_id' = :'H1'));
select pg_temp.chk('B6 photo-only game: has_note false, has_photo true',
  (select not (g->>'has_note')::boolean and (g->>'has_photo')::boolean
     from r1, jsonb_array_elements(r->'games') g where g->>'game_id' = 'bbbbbbbb-0000-0000-0000-000000000003'));
select pg_temp.chk('B7 players[]: deleted seat deleted:true, no user_id key anywhere, places from winners + score',
  (select bool_or((p->>'deleted')::boolean and p->>'display_name' = 'Deleted player')
          and bool_and(not (p ? 'user_id')) and bool_and(not (p->>'is_me')::boolean)
          and string_agg(p->>'place', ',' order by (p->>'score')::numeric desc) = '1,2,3'
     from r1, jsonb_array_elements(r->'games') g, jsonb_array_elements(g->'players') p where g->>'game_id' = :'H1'));

-- paging: 73 rows at 10/page -> 8 pages, distinct, strictly descending (ended_at, id), stable on re-fetch
create temp table pages (n int, gid uuid, ended timestamptz, pos int);
do $$
declare r jsonb; c_end timestamptz; c_id uuid; n int := 0;
begin
  loop
    n := n + 1;
    r := public.list_friend_games('00000000-0000-0000-0000-0000000000b1', c_end, c_id, 10);
    insert into pages select n, (g->>'game_id')::uuid, (g->>'ended_at')::timestamptz, o::int
      from jsonb_array_elements(r->'games') with ordinality as t(g, o);
    exit when r->'next_cursor' is null or r->'next_cursor' = 'null'::jsonb or n > 20;
    c_end := (r->'next_cursor'->>'ended_at')::timestamptz; c_id := (r->'next_cursor'->>'id')::uuid;
  end loop;
end $$;
select pg_temp.chk('B8 paging: 8 pages, 73 distinct games, no overlap',
  (select max(n) = 8 and count(*) = 73 and count(distinct gid) = 73 from pages));
select pg_temp.chk('B9 paging order strictly descending by (ended_at, id), including ended_at ties',
  (select bool_and(ok) from (select (ended, gid) > (lead(ended) over w, lead(gid) over w) or lead(gid) over w is null as ok
                               from pages window w as (order by n, pos)) s));
select pg_temp.chk('B10 cursor stable: re-fetching page 3 with page 2''s cursor gives the same ids',
  (select array_agg((g->>'game_id')::uuid order by o) = (select array_agg(gid order by pos) from pages where n = 3)
     from (select public.list_friend_games(:'PAT', (select ended from pages where n = 2 and pos = 10), (select gid from pages where n = 2 and pos = 10), 10) r) s,
          jsonb_array_elements(r->'games') with ordinality as t(g, o)));

-- get_game_note adds the summary for note games; not for a game without a note
select pg_temp.chk('B11 get_game_note (friend, H1): game summary with players',
  (select r->'game'->>'game_id' = :'H1' and jsonb_array_length(r->'game'->'players') = 3 from (select public.get_game_note(:'H1') r) s));
select pg_temp.chk('B12 get_game_note (friend, H2 unposted): not_found', (public.get_game_note(:'H2'))->>'error' = 'not_found');
select pg_temp.chk('B12b get_game_note (friend, H6 posted, no note): ok, note null, game summary present',
  (select (r->>'ok')::boolean and r->>'note' is null and r->'game'->>'game_id' = 'bbbbbbbb-0000-0000-0000-000000000006'
     from (select public.get_game_note('bbbbbbbb-0000-0000-0000-000000000006') r) s));
select pg_temp.chk('B12c friend: unposted H5 note hidden (RPC + RLS + storage)',
  (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000005'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('B12d friend RLS: H5 note row and photo object invisible, H1 photo visible',
  (select count(*) = 0 from public.game_notes where game_id = 'bbbbbbbb-0000-0000-0000-000000000005')
  and (select count(*) = 0 from storage.objects where name like 'bbbbbbbb-0000-0000-0000-000000000005/%')   -- photo AND thumb
  and (select count(*) = 1 from storage.objects where name like 'bbbbbbbb-0000-0000-0000-000000000001/%'));
reset role;

-- ------------------------------------------------------------------ denied callers
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
select pg_temp.chk('B13 non-friend: not_friends, and get_game_note not_found',
  (public.list_friend_games(:'PAT'))->>'error' = 'not_friends' and (public.get_game_note(:'H1'))->>'error' = 'not_found');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
select pg_temp.chk('B14 pending friend: not_friends, and get_game_note not_found',
  (public.list_friend_games(:'PAT'))->>'error' = 'not_friends' and (public.get_game_note(:'H1'))->>'error' = 'not_found');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.chk('B15 group member (not a player, not a friend): no list, no note',
  (public.list_friend_games(:'PAT'))->>'error' = 'not_friends' and (public.get_game_note(:'H1'))->>'error' = 'not_found');
select pg_temp.as_user(null);
select pg_temp.chk('B16 no JWT: not_signed_in', (public.list_friend_games(:'PAT'))->>'error' = 'not_signed_in');
set role anon;
select pg_temp.expect_err('B17 anon role: list_friend_games denied', $q$select public.list_friend_games('00000000-0000-0000-0000-0000000000b1')$q$, '42501');
reset role;

-- ------------------------------------------------------------------ self and recorder views
select pg_temp.as_user(:'PAT');
select pg_temp.chk('B18 self: Pat lists his own posted games (73) with i_played true',
  (select (r->>'total')::int = 73 and (select bool_and((g->>'i_played')::boolean) from jsonb_array_elements(r->'games') g) from (select public.list_friend_games(:'PAT', null, null, 50) r) s));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('B19 Rita is not Pat''s friend -> not_friends', (public.list_friend_games(:'PAT'))->>'error' = 'not_friends');
select pg_temp.chk('B20 Rita (recorder) get_game_note H1: summary with can_edit true and i_played true',
  (select (r->'game'->>'can_edit')::boolean and (r->'game'->>'i_played')::boolean from (select public.get_game_note(:'H1') r) s));

select pg_temp.as_user(:'PAT');
select pg_temp.chk('B18b player Pat still sees the unposted H5 note', (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000005'))->>'note' = 'Unposted note');
select pg_temp.chk('B18c only the recorder can post: Pat forbidden', (public.set_game_posted('bbbbbbbb-0000-0000-0000-000000000005', true))->>'error' = 'forbidden');

-- ------------------------------------------------------------------ set_game_posted / is_posted
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('S1 set_game_posted input checks: null -> invalid_input, unknown -> not_found',
  (public.set_game_posted(:'H1', null))->>'error' = 'invalid_input'
  and (public.set_game_posted('bbbbbbbb-0000-0000-0000-0000000000ff', true))->>'error' = 'not_found');
select pg_temp.chk('S2 unpost H1 -> {ok, is_posted:false, posted_at:null}',
  (select r->>'ok' = 'true' and r->>'is_posted' = 'false' and r->'posted_at' = 'null'::jsonb from (select public.set_game_posted(:'H1', false) r) s));
select pg_temp.chk('S2b row: is_posted false, posted_at null', (select not is_posted and posted_at is null from public.games where id = :'H1'));
select pg_temp.chk('S3 idempotent: unposting again stays false/null', (select r->>'is_posted' = 'false' and r->'posted_at' = 'null'::jsonb from (select public.set_game_posted(:'H1', false) r) s));
select pg_temp.chk('S4 get_game_detail returns is_posted to the recorder', (public.get_game_detail(:'H1'))->'game'->>'is_posted' = 'false');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('S5 unposting drops friend access on the next read (list, note, detail summary)',
  not exists (select 1 from jsonb_array_elements((public.list_friend_games(:'PAT', null, null, 50))->'games') g where g->>'game_id' = :'H1')
  and (public.get_game_note(:'H1'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('S6 unposted: friend loses the photo object (storage RLS)', (select count(*) = 0 from storage.objects where name like 'bbbbbbbb-0000-0000-0000-000000000001/%'));
reset role;
select pg_temp.chk('S7 friend cannot post someone else''s game', (public.set_game_posted(:'H1', true))->>'error' = 'forbidden');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
create temp table s8 as select public.set_game_posted(:'H1', true) r;
select pg_temp.chk('S8 repost: is_posted true, posted_at set and matches the row',
  (select r->>'is_posted' = 'true' and (r->>'posted_at')::timestamptz = (select posted_at from public.games where id = :'H1') from s8));
select pg_temp.chk('S8b posting again keeps the original posted_at', (public.set_game_posted(:'H1', true))->>'posted_at' = (select r->>'posted_at' from s8));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('S9 friend sees H1 again', (public.get_game_note(:'H1'))->>'note' = 'Pat almost won');
-- Log vs Log and post: the recorder sets is_posted on INSERT; later direct UPDATEs are ignored
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
insert into public.games (id, client_game_id, created_by, game_type, winner, is_posted) values
 ('bbbbbbbb-0000-0000-0000-0000000000a1','logpost','00000000-0000-0000-0000-0000000000a1','hearts','Rita', true),
 ('bbbbbbbb-0000-0000-0000-0000000000a2','logonly','00000000-0000-0000-0000-0000000000a1','hearts','Rita', default);
select pg_temp.chk('S10 log-and-post insert stores true + posted_at; plain log defaults false / null',
  (select bool_and(is_posted = (client_game_id = 'logpost') and (posted_at is not null) = is_posted) from public.games where client_game_id in ('logpost','logonly')));
insert into public.games (created_by, client_game_id, game_type, is_posted, posted_at) values ('00000000-0000-0000-0000-0000000000a1','forged','hearts', false, '2020-01-01');
select pg_temp.chk('S10b client cannot forge posted_at', (select posted_at is null from public.games where client_game_id = 'forged'));
update public.games set is_posted = false where id = 'bbbbbbbb-0000-0000-0000-0000000000a1';
insert into public.games (created_by, client_game_id, game_type, is_posted) values ('00000000-0000-0000-0000-0000000000a1','logonly','hearts', true)
  on conflict (created_by, client_game_id) do update set is_posted = excluded.is_posted, winner = 'Rita';
select pg_temp.chk('S11 direct UPDATE / re-save upsert cannot change is_posted (guard)',
  (select bool_and(is_posted = (client_game_id = 'logpost')) from public.games where client_game_id in ('logpost','logonly')));
select pg_temp.chk('S12 loadMyGames-style select can read is_posted', (select count(*) = 2 from public.games where client_game_id in ('logpost','logonly') and is_posted is not null));
select pg_temp.expect_err('S13 cannot log a game as someone else (RLS)', $q$insert into public.games (created_by, client_game_id, game_type, is_posted) values ('00000000-0000-0000-0000-0000000000b1','x','hearts', true)$q$, '42501');
reset role;
select pg_temp.chk('S14 set_game_posted grants: anon none, authenticated yes',
  not has_function_privilege('anon','public.set_game_posted(uuid,boolean)','execute')
  and has_function_privilege('authenticated','public.set_game_posted(uuid,boolean)','execute'));

-- ------------------------------------------------------------------ unfriend revokes on the next read
delete from public.friendships where requester_id = '00000000-0000-0000-0000-0000000000c1' and addressee_id = :'PAT';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('B21 after unfriend: list not_friends, get_game_note not_found, no storage/RLS rows',
  (public.list_friend_games(:'PAT'))->>'error' = 'not_friends' and (public.get_game_note(:'H1'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('B22 after unfriend: game_notes RLS returns nothing', (select count(*) = 0 from public.game_notes));
reset role;

-- ================================================================== mockup deltas (UI, 2026-12-01)
-- get_game_detail friend view (item 2), every player sees is_posted (item 3)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select public.set_game_posted('bbbbbbbb-0000-0000-0000-000000000003', true) is not null as h3 \gset
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000b1','accepted');      -- Fay <-> Pat again
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
create temp table gd as select public.get_game_detail(:'H1') r;
select pg_temp.chk('G1 friend (not a player) gets a POSTED game read-only: can_edit false, read_only, viewer friend',
  (select (r->>'ok')::boolean and r->'game'->>'can_edit' = 'false' and r->'game'->>'is_owner' = 'false'
          and r->'game'->>'read_only' = 'true' and r->'game'->>'viewer' = 'friend' and r->'game'->>'is_posted' = 'true'
          and r->'game'->>'posted_at' is not null and jsonb_array_length(r->'game'->'participants') = 3 from gd));
select pg_temp.chk('G2 friend view carries no account ids (no user_id / userId anywhere)',
  (select r::text !~ '"user_?[iI]d"' from gd));
select pg_temp.chk('G3 friend: unposted game stays forbidden', (public.get_game_detail(:'H2'))->>'error' = 'forbidden');
select pg_temp.chk('G4 friend cannot edit a posted game (update_game_record forbidden)',
  (public.update_game_record(:'H1', '{"players":[{"name":"X","score":1}]}'))->>'error' = 'forbidden');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
select pg_temp.chk('G5 non-friend: posted game forbidden', (public.get_game_detail(:'H1'))->>'error' = 'forbidden');
select pg_temp.as_user(:'PAT');
select pg_temp.chk('G6 player (not recorder): get_game_detail unchanged + is_posted/posted_at, viewer player, read_only',
  (select r->'game'->>'is_posted' = 'true' and r->'game'->>'posted_at' is not null and r->'game'->>'viewer' = 'player'
          and r->'game'->>'read_only' = 'true' and r::text ~ '"user_id"' from (select public.get_game_detail(:'H1') r) s));
set role authenticated;
select pg_temp.chk('G7 player (not recorder) reads is_posted/posted_at through the loadMyGames games select (RLS)',
  (select count(*) = 2 and bool_and(is_posted and posted_at is not null) from public.games where id in (:'H1', 'bbbbbbbb-0000-0000-0000-000000000003')));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('G8 recorder: viewer recorder, can_edit true, read_only false',
  (select r->'game'->>'viewer' = 'recorder' and r->'game'->>'can_edit' = 'true' and r->'game'->>'read_only' = 'false' from (select public.get_game_detail(:'H1') r) s));

-- update_game_record never touches is_posted / posted_at (item 5)
insert into public.games (id, client_game_id, created_by, game_type, winner, is_posted) values
 ('bbbbbbbb-0000-0000-0000-000000000011','h11','00000000-0000-0000-0000-0000000000a1','hearts','Gus', true);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('bbbbbbbb-0000-0000-0000-000000000011',null,'Gus',9,true,0), ('bbbbbbbb-0000-0000-0000-000000000011',null,'Ann',2,false,1);
create temp table h11 as select posted_at from public.games where id = 'bbbbbbbb-0000-0000-0000-000000000011';
select pg_temp.chk('U1 recorder edits the posted game via update_game_record',
  (public.update_game_record('bbbbbbbb-0000-0000-0000-000000000011', '{"game":{"winner":"Ann","payload":{"players":[{"name":"Gus","score":1},{"name":"Ann","score":99,"is_winner":true}]}},"participants":[{"seat_order":0,"display_name":"Gus","score":1,"is_winner":false},{"seat_order":1,"display_name":"Ann","score":99,"is_winner":true}]}'))->>'ok' = 'true');
select pg_temp.chk('U2 is_posted and posted_at unchanged after update_game_record',
  (select g.is_posted and g.posted_at = h.posted_at and g.winner = 'Ann' from public.games g, h11 h where g.id = 'bbbbbbbb-0000-0000-0000-000000000011'));

-- linked/claimed players read the original game's flag; group membership never grants friend access (item 7)
insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000000a3','vic@example.com', now()), ('00000000-0000-0000-0000-0000000000b3','wes@example.com', now()),
 ('00000000-0000-0000-0000-0000000000a4','lou@example.com', now()), ('00000000-0000-0000-0000-0000000000b4','lia@example.com', now()),
 ('00000000-0000-0000-0000-0000000000a5','kim@example.com', now()), ('00000000-0000-0000-0000-0000000000b5','kip@example.com', now()),
 ('00000000-0000-0000-0000-0000000000a6','oli@example.com', now()), ('00000000-0000-0000-0000-0000000000b6','ona@example.com', now());
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000000a3','Vic','vic@example.com','VICC-0011'), ('00000000-0000-0000-0000-0000000000b3','Wes','wes@example.com','WESS-0012'),
 ('00000000-0000-0000-0000-0000000000a4','Lou','lou@example.com','LOUU-0013'), ('00000000-0000-0000-0000-0000000000b4','Lia','lia@example.com','LIAA-0014'),
 ('00000000-0000-0000-0000-0000000000a5','Kim','kim@example.com','KIMM-0015'), ('00000000-0000-0000-0000-0000000000b5','Kip','kip@example.com','KIPP-0016'),
 ('00000000-0000-0000-0000-0000000000a6','Oli','oli@example.com','OLII-0017'), ('00000000-0000-0000-0000-0000000000b6','Ona','ona@example.com','ONAA-0018')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000a3','accepted'),   -- Rita <-> Vic (so Rita may link Vic)
 ('00000000-0000-0000-0000-0000000000b3','00000000-0000-0000-0000-0000000000a3','accepted'),   -- Wes <-> Vic
 ('00000000-0000-0000-0000-0000000000b4','00000000-0000-0000-0000-0000000000a4','accepted'),   -- Lia <-> Lou (recorder)
 ('00000000-0000-0000-0000-0000000000b5','00000000-0000-0000-0000-0000000000a5','accepted'),   -- Kip <-> Kim (player)
 ('00000000-0000-0000-0000-0000000000b6','00000000-0000-0000-0000-0000000000a6','accepted');   -- Ona <-> Oli (player)
insert into public.games (id, client_game_id, created_by, game_type, winner, is_posted) values
 ('bbbbbbbb-0000-0000-0000-000000000010','h10','00000000-0000-0000-0000-0000000000a1','hearts','Vic', true);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('bbbbbbbb-0000-0000-0000-000000000010','00000000-0000-0000-0000-0000000000a1','Rita',1,false,0),
 ('bbbbbbbb-0000-0000-0000-000000000010',null,'Vic',9,true,1);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b3');
select pg_temp.chk('L1 before linking: Vic''s friend Wes is denied (Vic is only a guest name)', (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000010'))->>'error' = 'not_found');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
create temp table gcount as select count(*) n from public.games;
select pg_temp.chk('L2 recorder links Vic to his seat', (public.link_game_participant('bbbbbbbb-0000-0000-0000-000000000010', 'Vic', '00000000-0000-0000-0000-0000000000a3'))->>'ok' = 'true');
select pg_temp.chk('L3 linking makes no copy of the game', (select count(*) from public.games) = (select n from gcount));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
set role authenticated;
select pg_temp.chk('L4 linked player Vic reads is_posted from the original row', (select is_posted from public.games where id = 'bbbbbbbb-0000-0000-0000-000000000010'));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b3');
select pg_temp.chk('L5 after linking: Wes (friend of the linked player) sees the posted game', (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000010'))->>'ok' = 'true'
  and exists (select 1 from jsonb_array_elements((public.list_friend_games('00000000-0000-0000-0000-0000000000a3'))->'games') g where g->>'game_id' = 'bbbbbbbb-0000-0000-0000-000000000010'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('L6 unpost the original: linked player''s friend loses it on the next read',
  (public.set_game_posted('bbbbbbbb-0000-0000-0000-000000000010', false))->>'is_posted' = 'false');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b3');
select pg_temp.chk('L7 Wes denied after unpost', (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000010'))->>'error' = 'not_found');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.chk('L8 group member (Rita''s group, not her friend): list_friend_games(Rita) not_friends',
  (public.list_friend_games('00000000-0000-0000-0000-0000000000a1'))->>'error' = 'not_friends');
select pg_temp.chk('L9 group member: a posted game outside the group stays forbidden (group gives no friend access)',
  (public.get_game_detail('bbbbbbbb-0000-0000-0000-000000000003'))->>'error' = 'forbidden'
  and (public.get_game_note('bbbbbbbb-0000-0000-0000-000000000003'))->>'error' = 'not_found');

-- audience = friends of everyone who played (Rand 2026-12-01) + account deletion (steering a/b/c)
--  H9: Lou records, Kim and Oli play (accounts), posted, Lou's note.
insert into public.games (id, client_game_id, created_by, game_type, winner, is_posted) values
 ('bbbbbbbb-0000-0000-0000-000000000009','h9','00000000-0000-0000-0000-0000000000a4','catan','Kim', true);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('bbbbbbbb-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000a4','Lou',7,false,0),
 ('bbbbbbbb-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000a5','Kim',10,true,1),
 ('bbbbbbbb-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000a6','Oli',5,false,2);
insert into public.game_notes (game_id, author_id, note) values ('bbbbbbbb-0000-0000-0000-000000000009','00000000-0000-0000-0000-0000000000a4','Kim''s big night');
\set H9 'bbbbbbbb-0000-0000-0000-000000000009'
select pg_temp.chk('A0 audience helper = every player (recorder + live seats)',
  (select array_agg(pid order by pid) from public._v30_post_audience(:'H9')) = array['00000000-0000-0000-0000-0000000000a4','00000000-0000-0000-0000-0000000000a5','00000000-0000-0000-0000-0000000000a6']::uuid[]);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b5');
select pg_temp.chk('A1 (a) friend of a NON-recorder player (Kip, friend of Kim) sees the posted game',
  (public.get_game_note(:'H9'))->>'note' = 'Kim''s big night' and (public.get_game_detail(:'H9'))->'game'->>'viewer' = 'friend');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b3');
select pg_temp.chk('A2 (b) a friend of nobody in the game (Wes) is denied',
  (public.get_game_note(:'H9'))->>'error' = 'not_found' and (public.get_game_detail(:'H9'))->>'error' = 'forbidden');
-- (c) Kim (a non-recorder player) deletes her account
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a5');
select pg_temp.chk('A3 Kim deletes her account (prepare ok)', (public.delete_my_account_prepare('DELETE'))->>'ok' = 'true');
select pg_temp.as_user(null);
delete from auth.users where id = '00000000-0000-0000-0000-0000000000a5';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000a5';
select pg_temp.chk('A4 deletion removed Kim''s seat link: user_id null + deleted_at, no v24 links, not in the audience',
  (select user_id is null and deleted_at is not null from public.game_participants where game_id = :'H9' and seat_order = 1)
  and not exists (select 1 from public.game_participant_links where user_id = '00000000-0000-0000-0000-0000000000a5')
  and not exists (select 1 from public._v30_post_audience(:'H9') where pid = '00000000-0000-0000-0000-0000000000a5'));
select pg_temp.chk('A4b plain player deletion: game stays posted (posted_at kept, recorder unchanged)',
  (select is_posted and posted_at is not null and created_by = '00000000-0000-0000-0000-0000000000a4' from public.games where id = :'H9'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b5');
select pg_temp.chk('A5 (c) Kim''s friend Kip loses access', (public.get_game_note(:'H9'))->>'error' = 'not_found' and (public.get_game_detail(:'H9'))->>'error' = 'forbidden');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b6');
select pg_temp.chk('A6 (c) Oli''s friend Ona keeps access', (public.get_game_note(:'H9'))->>'note' = 'Kim''s big night');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b4');
select pg_temp.chk('A7 (c) Lou''s friend Lia keeps access', (public.get_game_note(:'H9'))->>'ok' = 'true');
-- Lou (the RECORDER) deletes his account: game stays posted, his note is cleared, his friends drop
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
select pg_temp.chk('A8 recorder Lou deletes his account (prepare ok)', (public.delete_my_account_prepare('DELETE'))->>'ok' = 'true');
select pg_temp.as_user(null);
delete from auth.users where id = '00000000-0000-0000-0000-0000000000a4';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000a4';
select pg_temp.chk('A9 recorder deletion: game kept but unposted (is_posted false, posted_at null), created_by null, note cleared',
  (select not is_posted and posted_at is null and created_by is null from public.games where id = :'H9')
  and not exists (select 1 from public.game_notes where game_id = :'H9'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b4');
select pg_temp.chk('A10 Lou''s friend Lia loses access', (public.get_game_detail(:'H9'))->>'error' = 'forbidden');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b6');
select pg_temp.chk('A11 friend of a REMAINING player (Ona, friend of Oli) is denied after the recorder deletes',
  (public.get_game_note(:'H9'))->>'error' = 'not_found' and (public.get_game_detail(:'H9'))->>'error' = 'forbidden'
  and not exists (select 1 from jsonb_array_elements((public.list_friend_games('00000000-0000-0000-0000-0000000000a6'))->'games') g where g->>'game_id' = :'H9'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a6');
select pg_temp.chk('A12 remaining player Oli still has access (get_game_note ok, get_game_detail viewer player)',
  (public.get_game_note(:'H9'))->>'ok' = 'true' and (public.get_game_detail(:'H9'))->'game'->>'viewer' = 'player');
select pg_temp.chk('A13 nobody can repost it (set_game_posted forbidden for a player)', (public.set_game_posted(:'H9', true))->>'error' = 'forbidden');
