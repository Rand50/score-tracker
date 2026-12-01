-- Friends Feed load check (local only): caller with 200 accepted friends x 500 posted games each,
-- plus 100k posted games of 2,000 strangers as noise. Run by tests/run_v30_feed_bench.sh.
\set ON_ERROR_STOP 1
set session_replication_role = replica;   -- bulk load without triggers / FK checks
insert into auth.users (id, email)
select ('00000000-0000-0000-0001-' || lpad(i::text, 12, '0'))::uuid, 'b' || i || '@example.com' from generate_series(0, 2200) i;
insert into public.profiles (id, display_name, email, friend_code)
select ('00000000-0000-0000-0001-' || lpad(i::text, 12, '0'))::uuid, 'P' || i, 'b' || i || '@example.com', 'B' || lpad(i::text, 8, '0')
  from generate_series(0, 2200) i on conflict (id) do nothing;
create or replace function pg_temp.bu(i int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0001-' || lpad(i::text, 12, '0'))::uuid $$;
-- caller = 0; friends = 1..200; strangers = 201..2200
insert into public.friendships (requester_id, addressee_id, status)
select case when i % 2 = 0 then pg_temp.bu(0) else pg_temp.bu(i) end, case when i % 2 = 0 then pg_temp.bu(i) else pg_temp.bu(0) end, 'accepted' from generate_series(1, 200) i
union all select pg_temp.bu(201 + i), pg_temp.bu(201 + (i * 7 + 3) % 2000), 'accepted' from generate_series(0, 1999) i
union all select pg_temp.bu(201 + i), pg_temp.bu(0), 'pending' from generate_series(0, 49) i;
-- 100k games recorded by friends (500 each), 100k by strangers (50 each), 200 own
insert into public.games (id, client_game_id, created_by, game_type, winner, ended_at, is_posted, posted_at)
select gen_random_uuid(), 'fb' || r || '-' || k, pg_temp.bu(r), 'catan', 'P' || r, ts, true, ts
  from generate_series(1, 200) r, generate_series(1, 500) k,
       lateral (select timestamptz '2026-01-01' + make_interval(secs => ((r * 7919 + k * 104729) % 31000000))) t(ts);
insert into public.games (id, client_game_id, created_by, game_type, winner, ended_at, is_posted, posted_at)
select gen_random_uuid(), 'sb' || r || '-' || k, pg_temp.bu(r), 'hearts', 'P' || r, ts, true, ts
  from generate_series(201, 2200) r, generate_series(1, 50) k,
       lateral (select timestamptz '2026-01-01' + make_interval(secs => ((r * 6007 + k * 15485863) % 31000000))) t(ts);
insert into public.games (id, client_game_id, created_by, game_type, winner, ended_at, is_posted, posted_at)
select gen_random_uuid(), 'own' || k, pg_temp.bu(0), 'catan', 'P0', now(), k % 2 = 0, case when k % 2 = 0 then now() end from generate_series(1, 200) k;
-- seats: recorder, one other account (friend games: another friend; stranger games: another stranger), one guest
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select g.id, g.created_by, 'rec', 10, true, 0 from public.games g where g.client_game_id like any (array['fb%','sb%','own%']);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select g.id,
       case when g.client_game_id like 'fb%' then pg_temp.bu(1 + (abs(hashtext(g.id::text)) % 200))
            else pg_temp.bu(201 + (abs(hashtext(g.id::text)) % 2000)) end, 'other', 5, false, 1
  from public.games g where g.client_game_id like any (array['fb%','sb%']);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order)
select g.id, null, 'Guest', 1, false, 2 from public.games g where g.client_game_id like any (array['fb%','sb%']);
-- ~5% of friend games carry a short note
insert into public.game_notes (game_id, author_id, note)
select g.id, g.created_by, 'Note for ' || g.client_game_id from public.games g where g.client_game_id like 'fb%' and abs(hashtext(g.id::text)) % 20 = 0;
update public.game_participants gp set game_posted_at = g.posted_at from public.games g where g.id = gp.game_id;
set session_replication_role = origin;
vacuum analyze;
select 'games' k, count(*) from public.games union all select 'posted', count(*) from public.games where is_posted
union all select 'seats', count(*) from public.game_participants union all select 'friendships', count(*) from public.friendships;
