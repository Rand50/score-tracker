\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v30 G1 (2026-12-02): JPEG thumbnails for iPhones whose Safari cannot encode WebP from a canvas.
-- Own database (tests/run_v30_sql.sh picks up tests/v30_*_scenarios.sql). Never touches live.
-- Contract: photo  {game_id}/{uuid}.webp | {game_id}/{uuid}.jpg
--           thumb  {game_id}/{other uuid}.webp | {game_id}/{other uuid}.jpg   (lowercase; no .jpeg)
--           .webp = image/webp, .jpg = image/jpeg; every object <= 1048576 bytes (bucket cap).
-- Cast: Rita (recorder of G1), Pat (player in G1), Fay (accepted friend of Pat), Ned (stranger, records G2).
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;
create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims', case when p is null then '{}' else
    jsonb_build_object('sub', p, 'role', 'authenticated', 'iat', extract(epoch from now())::bigint,
      'amr', jsonb_build_array(jsonb_build_object('method','oauth','timestamp', extract(epoch from now())::bigint)))::text end, false);
end $$;
create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']';
end $$;
create or replace function pg_temp.nrows(p_sql text) returns int language plpgsql as $$
declare n int; begin execute p_sql; get diagnostics n = row_count; return n; end $$;
-- upload as the current user through the storage.objects RLS policies (role authenticated)
create or replace function pg_temp.up(p_name text, p_mime text default null, p_size bigint default null) returns text language plpgsql as $$
begin
  set local role authenticated;
  insert into storage.objects (bucket_id, name, owner_id, metadata)
  values ('game-photos', p_name, auth.uid()::text,
          case when p_mime is null and p_size is null then null
               else jsonb_strip_nulls(jsonb_build_object('mimetype', p_mime, 'size', p_size, 'eTag', '"x"', 'cacheControl', 'max-age=3600')) end);
  reset role;
  return 'ok';
exception when others then
  return sqlstate;
end $$;

insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000003a1','rita3@example.com', now()),
 ('00000000-0000-0000-0000-0000000003b1','pat3@example.com',  now()),
 ('00000000-0000-0000-0000-0000000003c1','fay3@example.com',  now()),
 ('00000000-0000-0000-0000-0000000003d1','ned3@example.com',  now());
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000003a1','Rita','rita3@example.com','RITA-3001'),
 ('00000000-0000-0000-0000-0000000003b1','Pat','pat3@example.com','PATT-3002'),
 ('00000000-0000-0000-0000-0000000003c1','Fay','fay3@example.com','FAYY-3003'),
 ('00000000-0000-0000-0000-0000000003d1','Ned','ned3@example.com','NEDD-3004')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000003c1','00000000-0000-0000-0000-0000000003b1','accepted');
insert into public.games (id, client_game_id, created_by, game_type, winner, payload) values
 ('bbbbbbbb-0000-0000-0000-000000000001','j1','00000000-0000-0000-0000-0000000003a1','catan','Rita',
  '{"players":[{"name":"Rita","userId":"00000000-0000-0000-0000-0000000003a1"},{"name":"Pat","userId":"00000000-0000-0000-0000-0000000003b1"}]}'),
 ('bbbbbbbb-0000-0000-0000-000000000002','j2','00000000-0000-0000-0000-0000000003d1','hearts','Ned',
  '{"players":[{"name":"Ned","userId":"00000000-0000-0000-0000-0000000003d1"}]}'),
 ('bbbbbbbb-0000-0000-0000-000000000003','j3','00000000-0000-0000-0000-0000000003a1','flip7','Rita',
  '{"players":[{"name":"Rita","userId":"00000000-0000-0000-0000-0000000003a1"}]}');
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('bbbbbbbb-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000003a1','Rita',10,true,0),
 ('bbbbbbbb-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000003b1','Pat',8,false,1),
 ('bbbbbbbb-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000003d1','Ned',5,true,0),
 ('bbbbbbbb-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000003a1','Rita',7,true,0);

\set G1 'bbbbbbbb-0000-0000-0000-000000000001'
\set G3 'bbbbbbbb-0000-0000-0000-000000000003'
\set PW 'bbbbbbbb-0000-0000-0000-000000000001/11111111-1111-4111-8111-111111111111.webp'
\set PJ 'bbbbbbbb-0000-0000-0000-000000000001/22222222-2222-4222-8222-222222222222.jpg'
\set TJ 'bbbbbbbb-0000-0000-0000-000000000001/33333333-3333-4333-8333-333333333333.jpg'
\set TW 'bbbbbbbb-0000-0000-0000-000000000001/44444444-4444-4444-8444-444444444444.webp'
\set TJ2 'bbbbbbbb-0000-0000-0000-000000000001/55555555-5555-4555-8555-555555555555.jpg'
\set G3P 'bbbbbbbb-0000-0000-0000-000000000003/66666666-6666-4666-8666-666666666666.jpg'
\set G3T 'bbbbbbbb-0000-0000-0000-000000000003/77777777-7777-4777-8777-777777777777.jpg'
\set G3O 'bbbbbbbb-0000-0000-0000-000000000003/88888888-8888-4888-8888-888888888888.jpg'
\set U 'bbbbbbbb-0000-0000-0000-000000000001/99999999-9999-4999-8999-9999999999'

-- ------------------------------------------------------------------ install
select pg_temp.chk('J1 bucket unchanged: private, 1048576 bytes, exactly image/webp + image/jpeg',
  (select not public and file_size_limit = 1048576 and allowed_mime_types @> array['image/webp','image/jpeg']
          and cardinality(allowed_mime_types) = 2 from storage.buckets where id = 'game-photos'));
select pg_temp.chk('J2 game_notes_thumb_in_folder allows (webp|jpg)',
  (select pg_get_constraintdef(oid) like '%(webp|jpg)$%' from pg_constraint
    where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder'));
select pg_temp.chk('J3 _v30_object_meta_ok is internal (no anon/authenticated execute)',
  not has_function_privilege('anon', 'public._v30_object_meta_ok(text,jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'public._v30_object_meta_ok(text,jsonb)', 'execute'));

-- ------------------------------------------------------------------ uploads (storage RLS as authenticated)
select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select pg_temp.chk('J4 recorder uploads a webp photo, a jpg photo, a jpg thumb and a webp thumb',
  pg_temp.up(:'PW', 'image/webp', 300000) = 'ok' and pg_temp.up(:'PJ', 'image/jpeg', 400000) = 'ok'
  and pg_temp.up(:'TJ', 'image/jpeg', 14000) = 'ok' and pg_temp.up(:'TW', 'image/webp', 9000) = 'ok');
select pg_temp.chk('J5 upload names other than lowercase .webp/.jpg are refused by the storage policy (42501)',
  pg_temp.up(:'U' || '01.jpeg', 'image/jpeg', 1) = '42501' and pg_temp.up(:'U' || '02.JPG', 'image/jpeg', 1) = '42501'
  and pg_temp.up(:'U' || '03.png', 'image/png', 1) = '42501' and pg_temp.up(:'U' || '04.heic', 'image/heic', 1) = '42501'
  and pg_temp.up(:'U' || '05.jpg.webp', 'image/webp', 1) = '42501' and pg_temp.up(:'U' || '06_thumb.jpg', 'image/jpeg', 1) = '42501');
select pg_temp.chk('J6 recorder cannot upload a jpg thumb into another recorder''s game folder (42501)',
  pg_temp.up('bbbbbbbb-0000-0000-0000-000000000002/33333333-3333-4333-8333-333333333333.jpg', 'image/jpeg', 100) = '42501');
select pg_temp.as_user('00000000-0000-0000-0000-0000000003b1');
select pg_temp.chk('J7 a player who is not the recorder cannot upload a jpg thumb (42501) or attach one (forbidden)',
  pg_temp.up(:'U' || '07.jpg', 'image/jpeg', 100) = '42501'
  and (public.update_game_note(:'G1', 'x', :'PW', null, :'TJ'))->>'error' = 'forbidden');

-- ------------------------------------------------------------------ update_game_note
select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select pg_temp.chk('J8 webp photo + jpg thumb accepted',
  (select r->>'ok' = 'true' and r->>'photo_path' = :'PW' and r->>'thumb_path' = :'TJ'
     from (select public.update_game_note(:'G1', 'iPhone night', :'PW', null, :'TJ') r) s));
select pg_temp.chk('J9 get_game_note returns the jpg thumb',
  (public.get_game_note(:'G1'))->>'thumb_path' = :'TJ');
select pg_temp.chk('J10 webp photo + webp thumb still accepted (old jpg thumb returned as old_thumb_path)',
  (select r->>'ok' = 'true' and r->>'thumb_path' = :'TW' and r->>'old_thumb_path' = :'TJ'
     from (select public.update_game_note(:'G1', 'iPhone night', :'PW', null, :'TW') r) s));
select pg_temp.chk('J11 replaced jpg thumb is queued for removal (orphan handling)',
  exists (select 1 from public.game_photo_trash where path = :'TJ' and reason = 'replaced'));
create temp table j12 as select public.update_game_note(:'G1', 'iPhone night', :'PJ', null, :'TJ') r;
select pg_temp.chk('J12 jpg photo + jpg thumb accepted; re-referenced jpg thumb leaves the trash queue',
  (select r->>'ok' = 'true' and r->>'photo_path' = :'PJ' and r->>'thumb_path' = :'TJ' from j12)
  and not exists (select 1 from public.game_photo_trash where path = :'TJ'));
select pg_temp.chk('J13 thumb extensions other than .webp/.jpg rejected (reason thumb_path): .jpeg .JPG .png .gif .heic',
  (select bool_and((public.update_game_note(:'G1', 'x', :'PJ', null, replace(:'TJ', '.jpg', e)))->>'reason' = 'thumb_path')
     from unnest(array['.jpeg', '.JPG', '.png', '.gif', '.heic']) e));
select pg_temp.chk('J14 jpg thumb in another game''s folder rejected (reason thumb_path)',
  (public.update_game_note(:'G1', 'x', :'PJ', null, 'bbbbbbbb-0000-0000-0000-000000000002/33333333-3333-4333-8333-333333333333.jpg'))->>'reason' = 'thumb_path');
select pg_temp.chk('J15 jpg thumb without a photo, or equal to the photo, rejected',
  (public.update_game_note(:'G1', 'x', null, null, :'TJ'))->>'reason' = 'thumb_path'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'PJ'))->>'reason' = 'thumb_path');
select pg_temp.chk('J16 jpg thumb must be uploaded first',
  (select r->>'error' = 'photo_not_uploaded' and r->>'reason' = 'thumb_path'
     from (select public.update_game_note(:'G1', 'x', :'PJ', null, :'TJ2') r) s));

-- size and type checks against Storage metadata (bucket cap 1048576 for photos and thumbs alike)
select pg_temp.chk('J17 a jpg thumb of exactly 1048576 bytes is accepted',
  pg_temp.up(:'TJ2', 'image/jpeg', 1048576) = 'ok'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'TJ2'))->>'thumb_path' = :'TJ2');
select pg_temp.chk('J18 oversize jpg thumb (1048577 bytes) rejected (invalid_input, thumb_path); note unchanged',
  pg_temp.up(:'U' || '18.jpg', 'image/jpeg', 1048577) = 'ok'
  and (select r->>'error' = 'invalid_input' and r->>'reason' = 'thumb_path' and r->>'message' like '%1 MB%'
         from (select public.update_game_note(:'G1', 'y', :'PJ', null, :'U' || '18.jpg') r) s)
  and (select thumb_path = :'TJ2' and note = 'x' from public.game_notes where game_id = :'G1'));
select pg_temp.chk('J19 oversize webp thumb rejected the same way',
  pg_temp.up(:'U' || '19.webp', 'image/webp', 2000000) = 'ok'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'U' || '19.webp'))->>'reason' = 'thumb_path');
select pg_temp.chk('J20 type must match extension: .jpg stored as image/webp, .webp stored as image/jpeg, .jpg as image/png -> rejected',
  pg_temp.up(:'U' || '20.jpg', 'image/webp', 100) = 'ok' and pg_temp.up(:'U' || '21.webp', 'image/jpeg', 100) = 'ok'
  and pg_temp.up(:'U' || '22.jpg', 'image/png', 100) = 'ok'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'U' || '20.jpg'))->>'reason' = 'thumb_path'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'U' || '21.webp'))->>'reason' = 'thumb_path'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'U' || '22.jpg'))->>'reason' = 'thumb_path');
select pg_temp.chk('J21 oversize or mistyped PHOTO rejected too (reason photo_path)',
  pg_temp.up(:'U' || '23.jpg', 'image/jpeg', 1048577) = 'ok' and pg_temp.up(:'U' || '24.jpg', 'image/webp', 100) = 'ok'
  and (public.update_game_note(:'G1', 'x', :'U' || '23.jpg', null, null))->>'reason' = 'photo_path'
  and (public.update_game_note(:'G1', 'x', :'U' || '24.jpg', null, null))->>'reason' = 'photo_path');
select pg_temp.chk('J22 objects with no metadata (or no size/mimetype keys) are not blocked by the metadata check',
  pg_temp.up(:'U' || '25.jpg') = 'ok'
  and (public.update_game_note(:'G1', 'x', :'PJ', null, :'U' || '25.jpg'))->>'ok' = 'true');
select pg_temp.chk('J23 resending the current photo + thumb (keep) is not re-checked and stays ok',
  (public.update_game_note(:'G1', 'kept', :'PJ', null, :'U' || '25.jpg'))->>'ok' = 'true');
select pg_temp.chk('J24 back to the 14 KB jpg thumb TJ', (public.update_game_note(:'G1', 'iPhone night', :'PJ', null, :'TJ'))->>'thumb_path' = :'TJ');

select pg_temp.as_user(null);
select pg_temp.chk('J25 table check: .jpg thumb in folder ok; .jpeg / other folder rejected (23514)',
  pg_temp.nrows(format('update public.game_notes set thumb_path = %L where game_id = %L', :'TJ', :'G1')) = 1
  and pg_temp.expect_err('x', format('update public.game_notes set thumb_path = %L where game_id = %L', replace(:'TJ', '.jpg', '.jpeg'), :'G1'), '23514') like 'PASS%'
  and pg_temp.expect_err('x', format('update public.game_notes set thumb_path = %L where game_id = %L',
        'bbbbbbbb-0000-0000-0000-000000000002/33333333-3333-4333-8333-333333333333.jpg', :'G1'), '23514') like 'PASS%');

-- ------------------------------------------------------------------ viewers, feed
select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select pg_temp.chk('J26 Rita posts G1', (public.set_game_posted(:'G1', true))->>'ok' = 'true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000003c1');
select pg_temp.chk('J27 Fay (friend of Pat) gets the jpg thumb in list_feed_games',
  (select bool_or(g->>'thumb_path' = :'TJ') from jsonb_array_elements((public.list_feed_games(null, null, 20))->'games') g));
set role authenticated;
select pg_temp.chk('J28 Fay can read the jpg thumb object (signed URL needs SELECT)', (select count(*) = 1 from storage.objects where name = :'TJ'));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000003d1');
set role authenticated;
select pg_temp.chk('J29 Ned (stranger) cannot read it', (select count(*) = 0 from storage.objects where name = :'TJ'));
reset role;

-- ------------------------------------------------------------------ export
select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select pg_temp.chk('J30 recorder export carries the jpg thumb_path (no signed URL)',
  (select g->'note'->>'thumb_path' = :'TJ' and g->'note'->>'photo_path' = :'PJ' and (g->'note') ? 'thumb_path'
          and position('token=' in g::text) = 0
     from jsonb_array_elements((public.export_my_data())->'games') g where g->>'id' = :'G1'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000003b1');
select pg_temp.chk('J31 player export carries the jpg thumb_path too',
  (select g->'note'->>'thumb_path' = :'TJ' from jsonb_array_elements((public.export_my_data())->'games') g where g->>'id' = :'G1'));

-- ------------------------------------------------------------------ account deletion (Rita)
select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1');
select pg_temp.chk('J32 solo game G3: jpg photo + jpg thumb + an orphan jpg (uploaded, never referenced)',
  pg_temp.up(:'G3P', 'image/jpeg', 200000) = 'ok' and pg_temp.up(:'G3T', 'image/jpeg', 12000) = 'ok' and pg_temp.up(:'G3O', 'image/jpeg', 5000) = 'ok'
  and (public.update_game_note(:'G3', 'solo', :'G3P', null, :'G3T'))->>'ok' = 'true');
create temp table j_del as select public.delete_my_account_prepare('DELETE') as r;
select pg_temp.chk('J33 prepare ok; photo_paths covers every jpg thumb, jpg photo and orphan of hers',
  (select (r->>'ok')::boolean and (r->'photo_paths') @> to_jsonb(array[:'TJ', :'PJ', :'G3P', :'G3T', :'G3O', :'TW', :'PW', :'TJ2']) from j_del));
select pg_temp.chk('J34 every path returned is accepted by the Edge Function filter regex',
  (select bool_and(p ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')
     from j_del, jsonb_array_elements_text(r->'photo_paths') p));
select pg_temp.chk('J35 her notes are gone; trash rows owned by her for the jpg thumbs',
  not exists (select 1 from public.game_notes where game_id in (:'G1', :'G3'))
  and (select count(*) = 2 from public.game_photo_trash where path in (:'TJ', :'G3T') and owner_id = '00000000-0000-0000-0000-0000000003a1'));
select pg_temp.chk('J36 retry returns the same paths (idempotent)',
  (public.delete_my_account_prepare('DELETE'))->'photo_paths' = (select r->'photo_paths' from j_del));
-- Edge Function (service role): remove the objects, then their trash rows
select pg_temp.as_user(null);
create temp table j37 as select
  pg_temp.nrows(format('delete from storage.objects where bucket_id = %L and name in (select jsonb_array_elements_text(r->%L) from j_del)', 'game-photos', 'photo_paths')) as objs,
  pg_temp.nrows(format('delete from public.game_photo_trash where owner_id = %L', '00000000-0000-0000-0000-0000000003a1')) as trash;
select pg_temp.chk('J37 service-role cleanup of the returned paths removes the objects and empties her queue',
  (select objs >= 8 and trash >= 8 from j37)
  and not exists (select 1 from storage.objects where name in (:'TJ', :'G3T', :'G3O'))
  and jsonb_array_length((select public.delete_my_account_prepare('DELETE') from (select pg_temp.as_user('00000000-0000-0000-0000-0000000003a1')) x)->'photo_paths') = 0);
select pg_temp.as_user(null);

-- ------------------------------------------------------------------ upgrade on re-apply
select pg_temp.chk('J38 setup: restore an old webp-only thumb constraint (as the pre-G1 file had it)',
  pg_temp.nrows($q$alter table public.game_notes drop constraint game_notes_thumb_in_folder$q$) = 0);
alter table public.game_notes add constraint game_notes_thumb_in_folder check (
  thumb_path is null or (photo_path is not null and thumb_path <> photo_path
    and thumb_path ~ ('^' || game_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.webp$')));
select pg_temp.chk('J38b the restored constraint is webp-only (so J39 proves an upgrade)',
  (select pg_get_constraintdef(oid) not like '%jpg%' from pg_constraint
    where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder'));
\ir ../supabase_v30_game_notes.sql
\pset tuples_only on
\pset format unaligned
select pg_temp.chk('J39 re-applying v30 upgrades the webp-only constraint to (webp|jpg)',
  (select pg_get_constraintdef(oid) like '%(webp|jpg)$%' from pg_constraint
    where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder'));
\ir ../supabase_v30_game_notes.sql
\pset tuples_only on
\pset format unaligned
select pg_temp.chk('J40 and a further re-apply leaves exactly one such constraint',
  (select count(*) = 1 from pg_constraint where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder'));
