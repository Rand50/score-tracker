\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v31 game-photos sweep helpers (supabase_v31_photo_sweep.sql). Run by tests/run_v31_sql.sh after v30 + v30.1
-- + v31 (applied 3x). Stock: as postgres. SAFEUPDATE=1: as login role authenticator with pg-safeupdate
-- preloaded, then SET ROLE service_role / anon / authenticated, the way PostgREST runs an RPC. Never live.
-- Paths follow the v30 contract {game_id}/{uuid}.webp|.jpg.
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;
create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']';
end $$;
create or replace function pg_temp.paths(j jsonb) returns text[] language sql as $$
  select coalesce(array_agg(e->>'path' order by e->>'path'), '{}') from jsonb_array_elements(j->'items') e $$;
create or replace function pg_temp.tag(x text) returns text language sql as $$
  select substring(x from '([a-z0-9]{3}\.(webp|jpg))$') $$;                                -- e.g. 'a01.webp'
create or replace function pg_temp.sfx(a text[]) returns text language sql as $$
  select coalesce(string_agg(pg_temp.tag(x), ',' order by x), '') from unnest(a) x $$;

-- Harness check: safeupdate really is loaded in SAFEUPDATE mode (one line either way, so counts match).
create table public._v31_probe (a int); insert into public._v31_probe values (1);
select case when current_setting('session_preload_libraries', true) like '%safeupdate%'
  then pg_temp.expect_err('harness: safeupdate loaded, unqualified DELETE rejected (21000)', 'delete from public._v31_probe', '21000')
  else pg_temp.chk('harness: stock mode (safeupdate not loaded)', true) end;
drop table public._v31_probe;

insert into auth.users (id, email, last_sign_in_at) values ('00000000-0000-0000-0000-0000000031a1','rita31@example.com', now());
insert into public.profiles (id, display_name, email, friend_code) values ('00000000-0000-0000-0000-0000000031a1','Rita','rita31@example.com','RITA-3101')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.games (id, client_game_id, created_by, game_type, winner, payload) values
 ('cccccccc-0000-4000-8000-000000000001','s1','00000000-0000-0000-0000-0000000031a1','catan','Rita','{"players":[{"name":"Rita"}]}'),
 ('cccccccc-0000-4000-8000-000000000002','s2','00000000-0000-0000-0000-0000000031a1','hearts','Rita','{"players":[{"name":"Rita"}]}');
insert into storage.buckets (id, name, public) values ('other-bucket', 'other-bucket', false) on conflict (id) do nothing;

\set G1 'cccccccc-0000-4000-8000-000000000001'
\set G2 'cccccccc-0000-4000-8000-000000000002'
-- objects (name suffix -> meaning):
--  a01.webp referenced photo, 30 d     a02.jpg  referenced .jpg thumb, 30 d
--  a03.webp orphan 7.1 d               a04.jpg  orphan .jpg thumb 8 d       a05.webp orphan 6.9 d (grace: kept)
--  a06.webp queued in trash, 30 d, unreferenced                              a07.jpg  queued in trash AND referenced (note in G2)
--  a08.webp in trash but not in Storage (ghost)                              a09.webp orphan 9 d in other-bucket (never listed)
--  a10.webp orphan 12 d (for the 10-day grace check)                         a11.jpg  referenced .jpg photo of G2, 40 d
insert into storage.objects (bucket_id, name, metadata, created_at) values
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a01.webp', '{"size":1000,"mimetype":"image/webp"}', now() - interval '30 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a02.jpg',  '{"size":200,"mimetype":"image/jpeg"}',  now() - interval '30 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a03.webp', '{"size":300,"mimetype":"image/webp"}',  now() - interval '7.1 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a04.jpg',  '{"size":40,"mimetype":"image/jpeg"}',   now() - interval '8 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a05.webp', '{"size":500,"mimetype":"image/webp"}',  now() - interval '6.9 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a06.webp', '{"size":600,"mimetype":"image/webp"}',  now() - interval '30 days'),
 ('game-photos', :'G2'||'/11111111-0000-4000-8000-000000000a07.jpg',  '{"size":70,"mimetype":"image/jpeg"}',   now() - interval '30 days'),
 ('other-bucket', :'G1'||'/11111111-0000-4000-8000-000000000a09.webp', '{"size":9}',                           now() - interval '9 days'),
 ('game-photos', :'G1'||'/11111111-0000-4000-8000-000000000a10.webp', '{"size":"n/a"}',                        now() - interval '12 days'),
 ('game-photos', :'G2'||'/11111111-0000-4000-8000-000000000a11.jpg',  '{"size":110,"mimetype":"image/jpeg"}',  now() - interval '40 days');
insert into public.game_notes (game_id, author_id, note, photo_path, thumb_path) values
 (:'G1', '00000000-0000-0000-0000-0000000031a1', 'n1', :'G1'||'/11111111-0000-4000-8000-000000000a01.webp', :'G1'||'/11111111-0000-4000-8000-000000000a02.jpg'),
 (:'G2', '00000000-0000-0000-0000-0000000031a1', 'n2', :'G2'||'/11111111-0000-4000-8000-000000000a11.jpg',  :'G2'||'/11111111-0000-4000-8000-000000000a07.jpg');
insert into public.game_photo_trash (path, owner_id, reason) values
 (:'G1'||'/11111111-0000-4000-8000-000000000a06.webp', '00000000-0000-0000-0000-0000000031a1', 'replaced'),
 (:'G2'||'/11111111-0000-4000-8000-000000000a07.jpg',  '00000000-0000-0000-0000-0000000031a1', 'replaced'),
 (:'G1'||'/11111111-0000-4000-8000-000000000a08.webp', '00000000-0000-0000-0000-0000000031a1', 'note_deleted');

-- ---- grants and attributes
select pg_temp.chk('all 4 helpers are SECURITY DEFINER with search_path=public',
  (select count(*) = 4 from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%'
     and prosecdef and proconfig = array['search_path=public']));
select pg_temp.chk('anon cannot execute any helper', (select bool_and(not has_function_privilege('anon', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%'));
select pg_temp.chk('authenticated cannot execute any helper', (select bool_and(not has_function_privilege('authenticated', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%'));
select pg_temp.chk('service_role can execute every helper', (select bool_and(has_function_privilege('service_role', oid, 'execute')) from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%'));
select pg_temp.chk('no PUBLIC execute grant (proacl has no "=X/")', (select bool_and(proacl is not null and not array_to_string(proacl, ',') ~ '(^|,)=X') from pg_proc where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%'));

set role anon;
select pg_temp.expect_err('anon: list_orphans denied (42501)', 'select public.sweep_photos_list_orphans()', '42501');
select pg_temp.expect_err('anon: forget_trash denied (42501)', 'select public.sweep_photos_forget_trash(array[''x''])', '42501');
reset role;
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000031a1', false);
select pg_temp.expect_err('authenticated (signed-in user): list_trash denied (42501)', 'select public.sweep_photos_list_trash()', '42501');
select pg_temp.expect_err('authenticated: list_orphans denied (42501)', 'select public.sweep_photos_list_orphans()', '42501');
select pg_temp.expect_err('authenticated: referenced denied (42501)', 'select public.sweep_photos_referenced(array[''x''])', '42501');
select pg_temp.expect_err('authenticated: forget_trash denied (42501)', 'select public.sweep_photos_forget_trash(array[''x''])', '42501');
select pg_temp.expect_err('authenticated: game_photo_trash table itself not readable (42501)', 'select count(*) from public.game_photo_trash', '42501');
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---- service_role: orphan listing
set role service_role;
select pg_temp.chk('orphans: only unreferenced game-photos objects older than 7 days, .jpg included, trash excluded',
  pg_temp.sfx(pg_temp.paths(public.sweep_photos_list_orphans())) = 'a03.webp,a04.jpg,a10.webp');
select pg_temp.chk('orphans: 6.9-day object kept by the grace, 7.1-day object listed',
  not (pg_temp.paths(public.sweep_photos_list_orphans()) && array[:'G1'||'/11111111-0000-4000-8000-000000000a05.webp'])
  and pg_temp.paths(public.sweep_photos_list_orphans()) && array[:'G1'||'/11111111-0000-4000-8000-000000000a03.webp']);
select pg_temp.chk('orphans: referenced photo (.webp) and referenced .jpg thumb never listed',
  not (pg_temp.paths(public.sweep_photos_list_orphans(1000)) && array[:'G1'||'/11111111-0000-4000-8000-000000000a01.webp', :'G1'||'/11111111-0000-4000-8000-000000000a02.jpg', :'G2'||'/11111111-0000-4000-8000-000000000a11.jpg']));
select pg_temp.chk('orphans: grace below 7 days is raised to 604800 (p_grace_seconds=1 lists the same)',
  (select (r->>'grace_seconds')::int = 604800 and pg_temp.sfx(pg_temp.paths(r)) = 'a03.webp,a04.jpg,a10.webp' from (select public.sweep_photos_list_orphans(100, null, 1) r) q));
select pg_temp.chk('orphans: a longer grace (10 days) lists only the 12-day orphan',
  pg_temp.sfx(pg_temp.paths(public.sweep_photos_list_orphans(100, null, 864000))) = 'a10.webp');
select pg_temp.chk('orphans: keyset paging (limit 2, then after the 2nd)',
  pg_temp.sfx(pg_temp.paths(public.sweep_photos_list_orphans(2))) = 'a03.webp,a04.jpg'
  and pg_temp.sfx(pg_temp.paths(public.sweep_photos_list_orphans(2, :'G1'||'/11111111-0000-4000-8000-000000000a04.jpg'))) = 'a10.webp');
select pg_temp.chk('orphans: limit 0 is raised to 1', jsonb_array_length(public.sweep_photos_list_orphans(0)->'items') = 1);
select pg_temp.chk('orphans: bytes from metadata.size (non-numeric -> null)',
  (select string_agg(coalesce(e->>'bytes','null'), ',' order by e->>'path') = '300,40,null' from jsonb_array_elements(public.sweep_photos_list_orphans()->'items') e));
-- ---- trash listing
select pg_temp.chk('trash: lists every queued path in path order with referenced / in_storage / bytes',
  (select string_agg(pg_temp.tag(e->>'path')||':'||(e->>'referenced')||':'||(e->>'in_storage')||':'||coalesce(e->>'bytes','null'), ',' order by e->>'path')
     from jsonb_array_elements(public.sweep_photos_list_trash()->'items') e) = 'a06.webp:false:true:600,a08.webp:false:false:null,a07.jpg:true:true:70');
select pg_temp.chk('trash: keyset paging (limit 1 after a06)',
  pg_temp.sfx(pg_temp.paths(public.sweep_photos_list_trash(1, :'G1'||'/11111111-0000-4000-8000-000000000a06.webp'))) = 'a08.webp');
select pg_temp.chk('referenced(): returns only the referenced subset (.webp photo, .jpg thumb), ignores unknown',
  public.sweep_photos_referenced(array[:'G1'||'/11111111-0000-4000-8000-000000000a01.webp', :'G2'||'/11111111-0000-4000-8000-000000000a07.jpg',
    :'G1'||'/11111111-0000-4000-8000-000000000a03.webp', 'nope'])->'referenced'
  = jsonb_build_array(:'G1'||'/11111111-0000-4000-8000-000000000a01.webp', :'G2'||'/11111111-0000-4000-8000-000000000a07.jpg'));
select pg_temp.chk('referenced(): null / empty -> []', public.sweep_photos_referenced(null)->'referenced' = '[]' and public.sweep_photos_referenced('{}')->'referenced' = '[]');
reset role;
select pg_temp.chk('list functions change nothing (trash still 3 rows)', (select count(*) from public.game_photo_trash) = 3);
select pg_temp.chk('list functions change nothing (storage objects intact)', (select count(*) from storage.objects where bucket_id = 'game-photos') = 9);

-- ---- forget_trash (qualified DELETE; runs under safeupdate in SAFEUPDATE mode)
set role service_role;
select pg_temp.chk('forget_trash(null) and (empty) delete nothing',
  (public.sweep_photos_forget_trash(null)->>'deleted')::int = 0 and (public.sweep_photos_forget_trash('{}')->>'deleted')::int = 0);
reset role;
select pg_temp.chk('forget_trash(null/empty): trash still 3 rows', (select count(*) from public.game_photo_trash) = 3);
set role service_role;
-- simulate one sweep run: referenced queued path a07 is dropped from the queue (object kept)
select pg_temp.chk('forget_trash drops the referenced queued .jpg row (1 deleted)',
  (public.sweep_photos_forget_trash(array[:'G2'||'/11111111-0000-4000-8000-000000000a07.jpg'])->>'deleted')::int = 1);
reset role;
-- Storage remove() of the unreferenced trash paths (a06 exists, a08 is not found) and of the orphans
delete from storage.objects where bucket_id = 'game-photos' and name in (:'G1'||'/11111111-0000-4000-8000-000000000a06.webp', :'G1'||'/11111111-0000-4000-8000-000000000a08.webp');
set role service_role;
select pg_temp.chk('forget_trash after the Storage delete (one found, one not found): 2 rows deleted, others untouched',
  (public.sweep_photos_forget_trash(array[:'G1'||'/11111111-0000-4000-8000-000000000a06.webp', :'G1'||'/11111111-0000-4000-8000-000000000a08.webp', 'not-queued'])->>'deleted')::int = 2);
reset role;
select pg_temp.chk('trash queue empty after the run', (select count(*) from public.game_photo_trash) = 0);
delete from storage.objects o where o.bucket_id = 'game-photos'
  and o.name = any (select e->>'path' from jsonb_array_elements(public.sweep_photos_list_orphans()->'items') e);
select pg_temp.chk('referenced objects survive the sweep (a01 photo, a02 .jpg thumb, a07 .jpg thumb that was queued, a11)',
  (select count(*) = 4 from storage.objects where bucket_id = 'game-photos' and pg_temp.tag(name) in ('a01.webp','a02.jpg','a07.jpg','a11.jpg')));
select pg_temp.chk('young object (6.9 d) survives; other bucket untouched',
  (select count(*) = 2 from storage.objects where pg_temp.tag(name) in ('a05.webp','a09.webp')));
set role service_role;
select pg_temp.chk('idempotent rerun: nothing left to list in trash or orphans',
  jsonb_array_length(public.sweep_photos_list_trash()->'items') = 0 and jsonb_array_length(public.sweep_photos_list_orphans()->'items') = 0);
select pg_temp.chk('idempotent rerun: forget_trash again deletes 0',
  (public.sweep_photos_forget_trash(array[:'G1'||'/11111111-0000-4000-8000-000000000a06.webp'])->>'deleted')::int = 0);
reset role;
-- the v30 trigger re-queues a path the note lets go; the sweep then sees it
update public.game_notes set thumb_path = null where game_id = :'G2';
set role service_role;
select pg_temp.chk('v30 trigger requeues the released .jpg thumb; trash listing shows it unreferenced',
  (select string_agg(pg_temp.tag(e->>'path')||':'||(e->>'referenced'), ',') from jsonb_array_elements(public.sweep_photos_list_trash()->'items') e) = 'a07.jpg:false');
select pg_temp.chk('a queued path is not listed as an orphan too (no double count)',
  jsonb_array_length(public.sweep_photos_list_orphans()->'items') = 0);
reset role;
