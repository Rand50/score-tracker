\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v30 section 11: Friends Feed (list_feed_games). Own database (tests/run_v30_sql.sh).
-- Caller U Uma. Accepted friends: Ava, Bo, Cy, Kai, Lyn. Pen = pending. Nia, Dee, Zed = strangers.
-- Gil = shares a group with Uma, not a friend.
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

-- users
insert into auth.users (id, email, last_sign_in_at)
select ('00000000-0000-0000-0000-0000000001' || lpad(i::text, 2, '0'))::uuid, lower(n) || '@example.com', now()
  from unnest(array['Uma','Ava','Bo','Cy','Kai','Lyn','Pen','Nia','Dee','Zed','Gil']) with ordinality as t(n, i);
insert into public.profiles (id, display_name, email, friend_code)
select ('00000000-0000-0000-0000-0000000001' || lpad(i::text, 2, '0'))::uuid, n, lower(n) || '@example.com', upper(rpad(n, 4, 'X')) || '-' || lpad(i::text, 4, '0')
  from unnest(array['Uma','Ava','Bo','Cy','Kai','Lyn','Pen','Nia','Dee','Zed','Gil']) with ordinality as t(n, i)
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;
select pg_temp.u('Uma') as "UMA" \gset
insert into public.friendships (requester_id, addressee_id, status)
select pg_temp.u('Uma'), pg_temp.u(n), 'accepted' from unnest(array['Ava','Cy','Lyn']) n
union all select pg_temp.u(n), pg_temp.u('Uma'), 'accepted' from unnest(array['Bo','Kai']) n
union all select pg_temp.u('Pen'), pg_temp.u('Uma'), 'pending'
union all select pg_temp.u('Nia'), pg_temp.u('Uma'), 'declined'
union all select pg_temp.u('Dee'), pg_temp.u('Zed'), 'accepted';
insert into public.groups (id, name, created_by) values ('99999999-0000-0000-0000-000000000011','Tuesday', pg_temp.u('Gil'));
insert into public.group_members (group_id, user_id, role) values
 ('99999999-0000-0000-0000-000000000011', pg_temp.u('Gil'), 'owner'), ('99999999-0000-0000-0000-000000000011', pg_temp.u('Uma'), 'member');

-- games: (id suffix, recorder, posted, group) ; seats added below
create temp table seed (n int, rec text, posted boolean, grp uuid, at timestamptz);
insert into seed values
 ( 1,'Ava', true, null, '2026-11-20 10:00+00'),  -- F1 friend recorded, long note + photo + thumb  -> in
 ( 2,'Dee', true, null, '2026-11-20 11:00+00'),  -- F2 stranger recorded, Bo played                -> in, via Bo
 ( 3,'Dee', true, null, '2026-11-20 12:00+00'),  -- F3 stranger recorded, Cy + Bo played           -> one row, via Bo
 ( 4,'Ava', false,null, null),                   -- F4 unposted                                     -> out
 ( 5,'Uma', true, null, '2026-11-20 13:00+00'),  -- F5 caller's own, Ava played                    -> out
 ( 6,'Pen', true, null, '2026-11-20 14:00+00'),  -- F6 pending friend recorded                     -> out
 ( 7,'Nia', true, null, '2026-11-20 15:00+00'),  -- F7 declined/stranger, guests                   -> out
 ( 8,'Gil', true, '99999999-0000-0000-0000-000000000011', '2026-11-20 16:00+00'), -- F8 group only -> out
 ( 9,'Dee', true, null, '2026-11-20 17:00+00'),  -- F9 Ava's seat deleted                          -> out
 (10,'Dee', true, null, '2026-11-20 18:00+00'),  -- F10 Uma has a seat, no friend in it            -> out (until Ava joins)
 (11,'Ava', true, null, '2026-11-20 19:00+00'),  -- F11 friend recorded, Uma played                -> in, i_played
 (12,'Kai', true, null, '2026-11-20 20:00+00'),  -- F12 Kai (friend) recorded, Bo played; Kai deletes later
 (13,'Dee', true, null, '2026-11-20 21:00+00'),  -- F13 stranger recorded, only Lyn played; Lyn deletes later
 (14,'Zed', true, null, '2026-11-20 10:00+00');  -- F14 stranger, guests, same posted_at as F1 (tie)
insert into seed select 100 + i, 'Bo', true, null, '2026-11-01 00:00+00'::timestamptz + make_interval(mins => i / 2) from generate_series(1, 60) i; -- pairs share posted_at
insert into public.games (id, client_game_id, created_by, group_id, game_type, winner, ended_at, is_posted)
select ('cccccccc-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid, 'f' || n, pg_temp.u(rec), grp, 'catan', rec, coalesce(at, '2026-11-19'), posted from seed;
do $$ begin
  perform set_config('tallyit.v30_post', 'on', true);
  update public.games g set posted_at = s.at from seed s
   where g.id = ('cccccccc-0000-0000-0000-' || lpad(s.n::text, 12, '0'))::uuid and s.posted;
end $$;
create or replace function pg_temp.g(n int) returns uuid language sql as $$ select ('cccccccc-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid $$;
-- recorder seat in every game
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select pg_temp.g(n), pg_temp.u(rec), rec, 10, true, 0 from seed;
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order, deleted_at) values
 (pg_temp.g(2),  pg_temp.u('Bo'), 'Bo', 3, false, 1, null),
 (pg_temp.g(2),  pg_temp.u('Zed'),'Zed',2, false, 2, null),
 (pg_temp.g(3),  pg_temp.u('Cy'), 'Cy', 3, false, 1, null),
 (pg_temp.g(3),  pg_temp.u('Bo'), 'Bo', 2, false, 2, null),
 (pg_temp.g(3),  null, 'Guesty', 1, false, 3, null),
 (pg_temp.g(5),  pg_temp.u('Ava'),'Ava',3, false, 1, null),
 (pg_temp.g(7),  null, 'Guest A', 3, false, 1, null),
 (pg_temp.g(9),  null, 'Ava', 3, false, 1, now()),
 (pg_temp.g(10), pg_temp.u('Uma'),'Uma',3, false, 1, null),
 (pg_temp.g(11), pg_temp.u('Uma'),'Uma',3, false, 1, null),
 (pg_temp.g(12), pg_temp.u('Bo'), 'Bo', 3, false, 1, null),
 (pg_temp.g(13), pg_temp.u('Lyn'),'Lyn',3, false, 1, null),
 (pg_temp.g(14), null, 'Guest Z', 3, false, 1, null);
insert into public.game_notes (game_id, author_id, note, photo_path, thumb_path) values
 (pg_temp.g(1), pg_temp.u('Ava'), repeat('word ', 50) || 'tail end of a long note',
  pg_temp.g(1) || '/11111111-1111-4111-8111-111111111111.webp', pg_temp.g(1) || '/22222222-2222-4222-8222-222222222222.webp'),
 (pg_temp.g(2), pg_temp.u('Dee'), 'Short note', null, null);

-- membership oracle: page through the whole feed (limit 7) and compare with the v30.1 rule (Rand 2026-12-02)
-- (posted AND (own OR recorder is an accepted friend OR a live seat is an accepted friend));
-- every feed game must also pass _v30_can_view_game_note (superset)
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
    i := i + 1; if i > 200 then raise exception 'cursor loop'; end if;
  end loop;
  return acc;
end $$;
create or replace function pg_temp.expected_ids(p_uid uuid) returns uuid[] language plpgsql as $$
declare v uuid[];
begin
  perform pg_temp.as_user(p_uid);
  select coalesce(array_agg(g.id order by g.posted_at desc, g.id desc), '{}') into v from public.games g
   where g.is_posted
     and (g.created_by = p_uid
          or public._v24_are_friends(p_uid, g.created_by)
          or exists (select 1 from public.game_participants gp
                      where gp.game_id = g.id and gp.user_id is not null and gp.deleted_at is null
                        and public._v24_are_friends(p_uid, gp.user_id)));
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

select pg_temp.chk('M1 oracle: for every caller, paged feed = (posted AND (own OR friend recorded OR friend seat)), same order, no gaps/dups; every item passes can_view'
  || coalesce(' mismatch: ' || nullif(pg_temp.oracle_all(), ''), ''), pg_temp.oracle_all() = '');

select pg_temp.as_user(:'UMA');
create temp table f as select pg_temp.feed_ids(:'UMA') ids;
select pg_temp.chk('E1 (v30.1: was "own recorded game excluded") own posted game F5 is listed, once', (select (select count(*) from unnest(ids) x where x = pg_temp.g(5)) = 1 from f));
select pg_temp.chk('E2 unposted (F4), pending friend (F6), declined/stranger (F7), group-only (F8), deleted seat (F9), stranger with guests (F14) excluded',
  not (select ids && array[pg_temp.g(4), pg_temp.g(6), pg_temp.g(7), pg_temp.g(8), pg_temp.g(9), pg_temp.g(14)] from f));
select pg_temp.chk('E3 included: F1, F2 (non-friend recorder, friend played), F3, F5 (own, v30.1), F11, F12, F13 and Bo''s 60',
  (select ids @> array[pg_temp.g(1), pg_temp.g(2), pg_temp.g(3), pg_temp.g(5), pg_temp.g(11), pg_temp.g(12), pg_temp.g(13)] and cardinality(ids) = 67 from f));
select pg_temp.chk('E3b F10: Uma sat in it but no accepted friend recorded or played -> hidden, although she can view it',
  not (select pg_temp.g(10) = any(ids) from f) and public._v30_can_view_game_note(pg_temp.g(10), :'UMA'));
select pg_temp.chk('E4 one row per game (F3 has two friends) and no duplicates anywhere',
  (select cardinality(ids) = (select count(distinct x) from unnest(ids) x) and (select count(*) from unnest(ids) x where x = pg_temp.g(3)) = 1 from f));
select pg_temp.chk('E5 paging with limit 1, 7 and 50 gives the same sequence (ties on posted_at broken by id)',
  (select pg_temp.feed_ids(:'UMA', 1) = ids and pg_temp.feed_ids(:'UMA', 50) = ids from f));
select pg_temp.as_user(:'UMA');

create temp table p1 as select public.list_feed_games() r;
select pg_temp.chk('P1 first page: default limit 20, ok, next_cursor set, no total',
  (select (r->>'ok')::boolean and jsonb_array_length(r->'games') = 20 and r->'next_cursor' ? 'posted_at' and r->'next_cursor' ? 'id' and not r ? 'total' from p1));
select pg_temp.chk('P2 limit clamped to 50 (1000 -> 50), 0 -> 1, null -> 20',
  jsonb_array_length((public.list_feed_games(null, null, 1000))->'games') = 50
  and jsonb_array_length((public.list_feed_games(null, null, 0))->'games') = 1
  and jsonb_array_length((public.list_feed_games(null, null, null))->'games') = 20);
select pg_temp.chk('P3 id without posted_at -> invalid_input', (public.list_feed_games(null, pg_temp.g(1)))->>'error' = 'invalid_input');
select pg_temp.chk('P4 last page: next_cursor null', (public.list_feed_games('2026-11-01 00:00:30+00', pg_temp.g(101)))->'next_cursor' = 'null'::jsonb);

create temp table it as select x from jsonb_array_elements((public.list_feed_games(null, null, 50))->'games') x;
select pg_temp.chk('I1 no account ids or full note/photo: no user_id, userId, recorder_id, photo_path, note, can_edit keys',
  (select bool_and(x::text !~ '"(user_id|userId|recorder_id|photo_path|note|can_edit)"') from it));
select pg_temp.chk('I2 F1: recorder Ava is a friend, via null, excerpt <=200 at a word boundary, truncated, thumb, posted_at, has_photo',
  (select x->>'recorder_name' = 'Ava' and (x->>'recorder_is_friend')::boolean and x->'via_friend_name' = 'null'::jsonb
          and char_length(x->>'note_excerpt') <= 200 and x->>'note_excerpt' ~ 'word$' and (x->>'note_truncated')::boolean
          and x->>'thumb_path' = pg_temp.g(1) || '/22222222-2222-4222-8222-222222222222.webp'
          and (x->>'posted_at')::timestamptz = '2026-11-20 10:00+00' and (x->>'has_photo')::boolean and not (x->>'i_played')::boolean
     from it where x->>'game_id' = pg_temp.g(1)::text));
select pg_temp.chk('I3 F2: posted by a non-friend, via_friend_name Bo, short note not truncated, players carry names/scores/place',
  (select x->>'recorder_name' = 'Dee' and not (x->>'recorder_is_friend')::boolean and x->>'via_friend_name' = 'Bo'
          and x->>'note_excerpt' = 'Short note' and not (x->>'note_truncated')::boolean
          and jsonb_array_length(x->'players') = 3 and x->'players'->0->>'place' = '1' and x->'players'->0 ? 'score'
     from it where x->>'game_id' = pg_temp.g(2)::text));
select pg_temp.chk('I4 F3: several friends -> deterministic via (Bo before Cy), guest name present',
  (select x->>'via_friend_name' = 'Bo' and x->'players' @> '[{"display_name":"Guesty"}]' from it where x->>'game_id' = pg_temp.g(3)::text));
select pg_temp.chk('I5 F10 not in the item list (own seat only)', not exists (select 1 from it where x->>'game_id' = pg_temp.g(10)::text));
select pg_temp.chk('I6 F11: friend recorded, caller played -> i_played, is_me on her seat',
  (select (x->>'i_played')::boolean and x->'players' @> '[{"display_name":"Uma","is_me":true}]' from it where x->>'game_id' = pg_temp.g(11)::text));
select pg_temp.chk('I7 anon cannot execute list_feed_games; authenticated can; helpers are not granted',
  not has_function_privilege('anon', 'public.list_feed_games(timestamptz,uuid,int)', 'execute')
  and has_function_privilege('authenticated', 'public.list_feed_games(timestamptz,uuid,int)', 'execute')
  and not has_function_privilege('authenticated', 'public._v30_feed_item(uuid,uuid)', 'execute'));
select pg_temp.as_user(null);
select pg_temp.chk('I8 not signed in', (public.list_feed_games())->>'error' = 'not_signed_in');

-- own-seat game shows once a friend is involved
select pg_temp.as_user(null);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
values (pg_temp.g(10), pg_temp.u('Ava'), 'Ava', 1, false, 2);
select pg_temp.as_user(:'UMA');
select pg_temp.chk('X1 friend Ava joins F10 -> it shows: i_played true, recorder not a friend, via Ava, no note fields',
  (select (x->>'i_played')::boolean and not (x->>'recorder_is_friend')::boolean and x->>'via_friend_name' = 'Ava'
          and x->'note_excerpt' = 'null'::jsonb and not (x->>'note_truncated')::boolean
     from jsonb_array_elements((public.list_feed_games(null, null, 50))->'games') x where x->>'game_id' = pg_temp.g(10)::text));
select pg_temp.as_user(null);
update public.game_participants set user_id = null, deleted_at = now() where game_id = pg_temp.g(10) and seat_order = 2;
select pg_temp.chk('X2 Ava''s seat deleted -> F10 hidden again; oracle holds',
  not (pg_temp.g(10) = any(pg_temp.feed_ids(:'UMA'))) and pg_temp.oracle_all() = '');
-- the recorder being a friend qualifies on its own (F11: Ava recorded, Uma sat in it)
select pg_temp.chk('X3 F11 (friend recorded, Uma sat in it) stays with i_played true',
  pg_temp.g(11) = any(pg_temp.feed_ids(:'UMA')));

-- re-post reorders
select pg_temp.as_user(pg_temp.u('Ava'));
select pg_temp.chk('R1 Ava unposts F1', (public.set_game_posted(pg_temp.g(1), false))->>'is_posted' = 'false');
select pg_temp.as_user(:'UMA');
select pg_temp.chk('R2 unposted F1 leaves the feed', not (pg_temp.g(1) = any(pg_temp.feed_ids(:'UMA'))));
select pg_temp.as_user(pg_temp.u('Ava'));
select pg_temp.chk('R3 Ava posts F1 again', (public.set_game_posted(pg_temp.g(1), true))->>'is_posted' = 'true');
select pg_temp.as_user(:'UMA');
select pg_temp.chk('R4 re-post moves F1 to the top', (public.list_feed_games(null, null, 1))->'games'->0->>'game_id' = pg_temp.g(1)::text);
select pg_temp.chk('M2 oracle still holds after the re-post', pg_temp.oracle_all() = '');

-- unfriend drops a friend's games on the next read
select pg_temp.as_user(null);
delete from public.friendships where requester_id = pg_temp.u('Uma') and addressee_id = pg_temp.u('Cy');
select pg_temp.chk('U1 unfriending Cy: F3 stays (Bo still links it), oracle holds',
  pg_temp.g(3) = any(pg_temp.feed_ids(:'UMA')) and pg_temp.oracle_all() = '');

-- recorder deletion: Kai deletes -> F12 unposted and gone, even though friend Bo played
select pg_temp.as_user(pg_temp.u('Kai'));
select pg_temp.chk('D1 Kai (recorder of F12) deletes his account', (public.delete_my_account_prepare('DELETE'))->>'ok' = 'true');
select pg_temp.as_user(null);
delete from auth.users where email = 'kai@example.com';
delete from public.profiles where email = 'kai@example.com';
select pg_temp.chk('D2 F12 unposted (is_posted false, posted_at null) and gone from Uma''s feed',
  (select not is_posted and posted_at is null from public.games where id = pg_temp.g(12))
  and not (pg_temp.g(12) = any(pg_temp.feed_ids(:'UMA'))));
-- player deletion: Lyn (only link to F13) deletes -> F13 stays posted but leaves Uma's feed
select pg_temp.as_user(pg_temp.u('Lyn'));
select pg_temp.chk('D3 Lyn (player in F13) deletes her account', (public.delete_my_account_prepare('DELETE'))->>'ok' = 'true');
select pg_temp.as_user(null);
delete from auth.users where email = 'lyn@example.com';
delete from public.profiles where email = 'lyn@example.com';
select pg_temp.chk('D4 F13 still posted, Lyn''s seat unlinked, and gone from her friend Uma''s feed',
  (select is_posted from public.games where id = pg_temp.g(13))
  and (select user_id is null and deleted_at is not null from public.game_participants where game_id = pg_temp.g(13) and seat_order = 1)
  and not (pg_temp.g(13) = any(pg_temp.feed_ids(:'UMA'))));
select pg_temp.chk('D5 friends of the remaining players keep F13 (Zed, friend of recorder Dee)',
  pg_temp.g(13) = any(pg_temp.feed_ids(pg_temp.u('Zed'))));
select pg_temp.chk('M3 oracle holds after both deletions', pg_temp.oracle_all() = '');

-- seat-side feed key (game_participants.game_posted_at) is trigger-kept and cannot be forged
select pg_temp.as_user(null);
select pg_temp.chk('K1 every seat mirrors its game''s posted_at (null while unposted)',
  not exists (select 1 from public.game_participants gp join public.games g on g.id = gp.game_id
               where gp.game_posted_at is distinct from g.posted_at));
update public.game_participants set game_posted_at = '2030-01-01' where game_id = pg_temp.g(2);
select pg_temp.chk('K2 a direct write of game_posted_at is overwritten from the game',
  (select bool_and(game_posted_at = '2026-11-20 11:00+00') from public.game_participants where game_id = pg_temp.g(2)));
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order, game_posted_at)
values (pg_temp.g(4), pg_temp.u('Bo'), 'Bo', 1, false, 1, '2030-01-01');
select pg_temp.chk('K3 a new seat on an unposted game gets null whatever the client sends', (select game_posted_at is null from public.game_participants where game_id = pg_temp.g(4) and seat_order = 1));
select pg_temp.as_user(pg_temp.u('Ava'));
select public.set_game_posted(pg_temp.g(4), true) is not null as p4 \gset
select pg_temp.as_user(null);
select pg_temp.chk('K4 posting rewrites the seats; F4 now in Uma''s feed via Ava; oracle holds',
  (select bool_and(gp.game_posted_at = g.posted_at) from public.game_participants gp join public.games g on g.id = gp.game_id where g.id = pg_temp.g(4))
  and pg_temp.g(4) = any(pg_temp.feed_ids(:'UMA')) and pg_temp.oracle_all() = '');
