\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v30 game note + photo scenarios. Prereq: auth stub + storage stub + social..v29 + v30 x3
-- (see tests/run_v30_sql.sh). Each check prints "PASS: ..." or "FAIL: ...".
-- Cast: R Rita (recorder), P Pat (linked player), F Fay (accepted friend of Pat, NOT in the game),
--       N Ned (stranger), Q Quin (pending friend of Pat), M Max (group member, not a player),
--       Z Zoe (her seat is deleted_at), Y Yan (accepted friend of Zoe only),
--       A Ada (records a shared game, then deletes her account), E Eli (removed straight from profiles).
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

-- ------------------------------------------------------------------ seed (superuser)
insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000000a1','rita@example.com', now()),
 ('00000000-0000-0000-0000-0000000000b1','pat@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000c1','fay@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000d1','ned@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000e1','quin@example.com', now()),
 ('00000000-0000-0000-0000-0000000000f1','max@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000a2','zoe@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000b2','yan@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000c2','ada@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000d2','eli@example.com',  now());
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000000a1','Rita','rita@example.com','RITA-0001'),
 ('00000000-0000-0000-0000-0000000000b1','Pat','pat@example.com','PATT-0002'),
 ('00000000-0000-0000-0000-0000000000c1','Fay','fay@example.com','FAYY-0003'),
 ('00000000-0000-0000-0000-0000000000d1','Ned','ned@example.com','NEDD-0004'),
 ('00000000-0000-0000-0000-0000000000e1','Quin','quin@example.com','QUIN-0005'),
 ('00000000-0000-0000-0000-0000000000f1','Max','max@example.com','MAXX-0006'),
 ('00000000-0000-0000-0000-0000000000a2','Zoe','zoe@example.com','ZOEE-0007'),
 ('00000000-0000-0000-0000-0000000000b2','Yan','yan@example.com','YANN-0008'),
 ('00000000-0000-0000-0000-0000000000c2','Ada','ada@example.com','ADAA-0009'),
 ('00000000-0000-0000-0000-0000000000d2','Eli','eli@example.com','ELII-0010')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;

insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000b1','accepted'),  -- Fay <-> Pat
 ('00000000-0000-0000-0000-0000000000e1','00000000-0000-0000-0000-0000000000b1','pending'),   -- Quin -> Pat
 ('00000000-0000-0000-0000-0000000000d1','00000000-0000-0000-0000-0000000000c1','accepted'),  -- Ned <-> Fay (friend of a friend)
 ('00000000-0000-0000-0000-0000000000b2','00000000-0000-0000-0000-0000000000a2','accepted');  -- Yan <-> Zoe

insert into public.groups (id, name, created_by) values
 ('99999999-0000-0000-0000-000000000001','Board Night','00000000-0000-0000-0000-0000000000a1');
insert into public.group_members (group_id, user_id, role) values
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','owner'),
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000f1','member');

-- G1 Rita's game in her group: Rita, Pat, guest Gus, Zoe's seat deleted (user_id null, deleted_at set)
-- G2 Ned's own game (a folder Rita may not use)
-- G3 Ada's game with Pat (kept by v29 after Ada deletes her account)
-- G4 Eli's game with Pat
insert into public.games (id, client_game_id, created_by, group_id, game_type, winner, payload) values
 ('aaaaaaaa-0000-0000-0000-000000000001','g1','00000000-0000-0000-0000-0000000000a1','99999999-0000-0000-0000-000000000001','catan','Rita',
  '{"players":[{"name":"Rita","userId":"00000000-0000-0000-0000-0000000000a1"},{"name":"Pat","userId":"00000000-0000-0000-0000-0000000000b1"},{"name":"Gus"},{"name":"Deleted player"}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000002','g2','00000000-0000-0000-0000-0000000000d1',null,'hearts','Ned',
  '{"players":[{"name":"Ned","userId":"00000000-0000-0000-0000-0000000000d1"}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000003','g3','00000000-0000-0000-0000-0000000000c2',null,'flip7','Ada',
  '{"players":[{"name":"Ada","userId":"00000000-0000-0000-0000-0000000000c2"},{"name":"Pat","userId":"00000000-0000-0000-0000-0000000000b1"}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000004','g4','00000000-0000-0000-0000-0000000000d2',null,'flip7','Eli',
  '{"players":[{"name":"Eli","userId":"00000000-0000-0000-0000-0000000000d2"},{"name":"Pat","userId":"00000000-0000-0000-0000-0000000000b1"}]}');
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','Rita',10,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','Pat',8,false,1),
 ('aaaaaaaa-0000-0000-0000-000000000001',null,'Gus',3,false,2),
 ('aaaaaaaa-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000d1','Ned',5,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000c2','Ada',9,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000b1','Pat',4,false,1),
 ('aaaaaaaa-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000d2','Eli',9,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000b1','Pat',4,false,1);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order, deleted_at) values
 ('aaaaaaaa-0000-0000-0000-000000000001',null,'Deleted player',1,false,3, now());

\set G1 'aaaaaaaa-0000-0000-0000-000000000001'
\set P1 'aaaaaaaa-0000-0000-0000-000000000001/11111111-1111-4111-8111-111111111111.webp'
\set P1B 'aaaaaaaa-0000-0000-0000-000000000001/22222222-2222-4222-8222-222222222222.jpg'

-- ------------------------------------------------------------------ install checks
select pg_temp.chk('S1 game_notes + trash have RLS on',
  (select bool_and(relrowsecurity) from pg_class where oid in ('public.game_notes'::regclass, 'public.game_photo_trash'::regclass)));
select pg_temp.chk('S2 bucket game-photos private, 1 MB, webp+jpeg, exactly one row',
  (select count(*) = 1 and bool_and(not public) and max(file_size_limit) = 1048576
          and bool_and(allowed_mime_types @> array['image/webp','image/jpeg']) from storage.buckets where id = 'game-photos'));
select pg_temp.chk('S3 exactly 3 game_photos_* storage policies (select/insert/delete, no update)',
  (select count(*) = 3 and count(*) filter (where cmd = 'UPDATE') = 0 from pg_policies
    where schemaname = 'storage' and tablename = 'objects' and policyname like 'game_photos_%'));
select pg_temp.chk('S4 anon cannot execute note RPCs; authenticated can',
  not has_function_privilege('anon','public.get_game_note(uuid)','execute')
  and not has_function_privilege('anon','public.update_game_note(uuid,text,text,timestamptz,text)','execute')
  and has_function_privilege('authenticated','public.update_game_note(uuid,text,text,timestamptz,text)','execute'));
select pg_temp.chk('S5 _v30_clear_user_notes not callable by clients',
  not has_function_privilege('authenticated','public._v30_clear_user_notes(uuid)','execute')
  and not has_function_privilege('anon','public._v30_clear_user_notes(uuid)','execute'));
select pg_temp.chk('S6 RPCs are SECURITY DEFINER with search_path=public',
  (select bool_and(prosecdef and proconfig @> array['search_path=public']) from pg_proc
    where pronamespace = 'public'::regnamespace and proname in ('get_game_note','update_game_note','_v30_can_view_game_note','_v30_clear_user_notes','delete_my_account_prepare')));
select pg_temp.chk('S7 authenticated has no direct insert/update/delete on game_notes',
  not has_table_privilege('authenticated','public.game_notes','insert')
  and not has_table_privilege('authenticated','public.game_notes','update')
  and not has_table_privilege('authenticated','public.game_notes','delete')
  and not has_table_privilege('authenticated','public.game_photo_trash','select'));

-- ------------------------------------------------------------------ recorder writes
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('R1 recorder adds a note',
  (public.update_game_note(:'G1', '  Great comeback by Pat  ', null))->>'note' = 'Great comeback by Pat');
select pg_temp.chk('R2 501-char note rejected (invalid_input/note_too_long, message says 500)',
  (select r->>'error' = 'invalid_input' and r->>'reason' = 'note_too_long' and r->>'message' like '%500%' from (select public.update_game_note(:'G1', repeat('x', 501), null) r) s));
select pg_temp.chk('R2b 1000-char note (old cap) rejected',
  (public.update_game_note(:'G1', repeat('x', 1000), null))->>'reason' = 'note_too_long');
select pg_temp.chk('R3 500-char note accepted',
  char_length((public.update_game_note(:'G1', repeat('y', 500), null))->>'note') = 500);
select pg_temp.chk('R3b multibyte: 500 x ''é'' (1000 bytes) accepted, 501 rejected',
  char_length((public.update_game_note(:'G1', repeat('é', 500), null))->>'note') = 500
  and octet_length(repeat('é', 500)) = 1000
  and (public.update_game_note(:'G1', repeat('é', 501), null))->>'reason' = 'note_too_long');
select pg_temp.chk('R3c multibyte: 500 emoji (4 bytes, 2 UTF-16 units each) accepted, 501 rejected; cap counts code points',
  char_length((public.update_game_note(:'G1', repeat('🎲', 500), null))->>'note') = 500
  and (public.update_game_note(:'G1', repeat('🎲', 501), null))->>'reason' = 'note_too_long');
select pg_temp.chk('R3d boundary after trim: 500 chars plus surrounding spaces accepted',
  char_length((public.update_game_note(:'G1', '   ' || repeat('q', 500) || '   ', null))->>'note') = 500);
select pg_temp.chk('R4 table check also caps at 500 (direct superuser write of 501 ASCII or 501 x ''é'' fails)',
  pg_temp.expect_err('x', $q$update public.game_notes set note = repeat('z', 501) where game_id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '23514') like 'PASS%'
  and pg_temp.expect_err('x', $q$update public.game_notes set note = repeat('é', 501) where game_id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '23514') like 'PASS%');
select pg_temp.chk('R4b constraint definition is the 500 one',
  (select pg_get_constraintdef(oid) like '%between 1 and 500%' or pg_get_constraintdef(oid) like '%<= 500)%'
     from pg_constraint where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_note_len'));
select pg_temp.chk('R5 photo in another game''s folder rejected',
  (public.update_game_note(:'G1', 'n', 'aaaaaaaa-0000-0000-0000-000000000002/11111111-1111-4111-8111-111111111111.webp'))->>'reason' = 'photo_path');
select pg_temp.chk('R6 nested/odd path rejected',
  (public.update_game_note(:'G1', 'n', :'G1' || '/../x.webp'))->>'reason' = 'photo_path'
  and (public.update_game_note(:'G1', 'n', :'G1' || '/11111111-1111-4111-8111-111111111111.png'))->>'reason' = 'photo_path');
select pg_temp.chk('R7 table check keeps photo inside the game folder',
  pg_temp.expect_err('x', $q$update public.game_notes set photo_path = 'aaaaaaaa-0000-0000-0000-000000000002/11111111-1111-4111-8111-111111111111.webp' where game_id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '23514') like 'PASS%');
select pg_temp.chk('R8 photo must be uploaded first',
  (public.update_game_note(:'G1', 'n', :'P1'))->>'error' = 'photo_not_uploaded');

-- storage uploads as role authenticated (policies enforced)
set role authenticated;
select pg_temp.chk('U1 recorder uploads into own game folder', 
  pg_temp.nrows(format('insert into storage.objects (bucket_id, name, owner, owner_id) values (%L, %L, auth.uid(), auth.uid()::text)', 'game-photos', :'P1')) = 1);
select pg_temp.expect_err('U2 recorder cannot upload into a game she did not record',
  $q$insert into storage.objects (bucket_id, name, owner_id) values ('game-photos','aaaaaaaa-0000-0000-0000-000000000002/33333333-3333-4333-8333-333333333333.webp', auth.uid()::text)$q$, '42501');
select pg_temp.expect_err('U3 recorder cannot upload a bad file name',
  $q$insert into storage.objects (bucket_id, name, owner_id) values ('game-photos','aaaaaaaa-0000-0000-0000-000000000001/cat.gif', auth.uid()::text)$q$, '42501');
reset role;
select pg_temp.chk('R9 recorder attaches uploaded photo',
  (public.update_game_note(:'G1', 'Great comeback by Pat', :'P1'))->>'photo_path' = :'P1');
select pg_temp.chk('R10 get_game_note as recorder: can_edit true',
  (select (r->>'ok')::boolean and (r->>'can_edit')::boolean and r->>'photo_path' = :'P1' from (select public.get_game_note(:'G1') r) s));
select pg_temp.chk('R11 stale expected_updated_at -> conflict',
  (public.update_game_note(:'G1', 'other', :'P1', now() - interval '1 day'))->>'error' = 'conflict');
select pg_temp.chk('R12 matching expected_updated_at -> ok',
  (public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1',
     (select updated_at from public.game_notes where game_id = :'G1')))->>'ok' = 'true');

-- ------------------------------------------------------------------ posting (friends need a posted game)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('P0a friend of a player: unposted G1 note is hidden', (public.get_game_note(:'G1'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('P0b friend: unposted G1 photo object hidden', (select count(*) = 0 from storage.objects where name = :'P1'));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('P0c recorder posts G1', (public.set_game_posted(:'G1', true))->>'is_posted' = 'true');

-- ------------------------------------------------------------------ who can view
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
select pg_temp.chk('V1 linked player can view (read-only)',
  (select (r->>'ok')::boolean and not (r->>'can_edit')::boolean and r->>'note' = 'Great comeback by Pat!' from (select public.get_game_note(:'G1') r) s));
select pg_temp.chk('V2 linked player cannot edit', (public.update_game_note(:'G1', 'hacked', null))->>'error' = 'forbidden');
set role authenticated;
select pg_temp.chk('V3 linked player: RLS select note row + photo object',
  (select count(*) from public.game_notes where game_id = :'G1') = 1
  and (select count(*) from storage.objects where bucket_id = 'game-photos' and name = :'P1') = 1);
select pg_temp.expect_err('V4 linked player cannot upload', $q$insert into storage.objects (bucket_id, name) values ('game-photos','aaaaaaaa-0000-0000-0000-000000000001/44444444-4444-4444-8444-444444444444.webp')$q$, '42501');
select pg_temp.chk('V5 linked player cannot delete the photo (0 rows)',
  pg_temp.nrows(format('delete from storage.objects where bucket_id = %L and name = %L', 'game-photos', :'P1')) = 0);
select pg_temp.expect_err('V6 no direct UPDATE on game_notes', $q$update public.game_notes set note = 'x' where true$q$, '42501');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('V7 accepted friend of a player (not in game) can view, read-only',
  (select (r->>'ok')::boolean and not (r->>'can_edit')::boolean and r->>'photo_path' = :'P1' from (select public.get_game_note(:'G1') r) s));
select pg_temp.chk('V8 friend cannot edit', (public.update_game_note(:'G1', 'x', null))->>'error' = 'forbidden');
set role authenticated;
select pg_temp.chk('V9 friend: RLS sees note + photo (signed URL possible), cannot delete',
  (select count(*) from public.game_notes where game_id = :'G1') = 1
  and (select count(*) from storage.objects where name = :'P1') = 1
  and pg_temp.nrows(format('delete from storage.objects where name = %L', :'P1')) = 0);
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
select pg_temp.chk('V10 non-friend denied (friend of a friend does not count)', (public.get_game_note(:'G1'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('V11 non-friend: RLS sees no note, no photo',
  (select count(*) from public.game_notes where game_id = :'G1') = 0 and (select count(*) from storage.objects where name = :'P1') = 0);
select pg_temp.chk('V12 cannot probe someone else''s access', not public._v30_can_view_game_note(:'G1', '00000000-0000-0000-0000-0000000000a1'));
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
select pg_temp.chk('V13 pending friend denied', (public.get_game_note(:'G1'))->>'error' = 'not_found');
set role authenticated;
select pg_temp.chk('V14 pending friend: RLS sees nothing',
  (select count(*) from public.game_notes) = 0 and (select count(*) from storage.objects where name = :'P1') = 0);
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
select pg_temp.chk('V15 group member who is not a player denied (option C)',
  public.can_view_game(:'G1') and (public.get_game_note(:'G1'))->>'error' = 'not_found');

select pg_temp.as_user('00000000-0000-0000-0000-0000000000b2');
select pg_temp.chk('V16 friend of a deleted seat''s former user denied', (public.get_game_note(:'G1'))->>'error' = 'not_found');

select pg_temp.as_user(null);
set role anon;
select pg_temp.expect_err('V17 anon: get_game_note denied', $q$select public.get_game_note('aaaaaaaa-0000-0000-0000-000000000001')$q$, '42501');
select pg_temp.chk('V18 anon: no photo objects visible', (select count(*) from storage.objects) = 0);
reset role;

-- ------------------------------------------------------------------ thumbs, recorder fields, History flags
\set TH1 'aaaaaaaa-0000-0000-0000-000000000001/a1a1a1a1-1111-4111-8111-111111111111.webp'
\set TH2 'aaaaaaaa-0000-0000-0000-000000000001/a2a2a2a2-2222-4222-8222-222222222222.webp'
\set TH3 'aaaaaaaa-0000-0000-0000-000000000001/a3a3a3a3-3333-4333-8333-333333333333.webp'
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
select pg_temp.chk('T1 thumb in another game''s folder rejected',
  (public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1', null, 'aaaaaaaa-0000-0000-0000-000000000002/a1a1a1a1-1111-4111-8111-111111111111.webp'))->>'reason' = 'thumb_path');
select pg_temp.chk('T2 thumb without a photo rejected', (public.update_game_note(:'G1', 'x', null, null, :'TH1'))->>'reason' = 'thumb_path');
select pg_temp.chk('T3 thumb must be .webp or .jpg (G1): .jpeg/.png rejected, a not-yet-uploaded .jpg passes the path check',
  (public.update_game_note(:'G1', 'x', :'P1', null, replace(:'TH1', '.webp', '.jpeg')))->>'reason' = 'thumb_path'
  and (public.update_game_note(:'G1', 'x', :'P1', null, replace(:'TH1', '.webp', '.png')))->>'reason' = 'thumb_path'
  and (public.update_game_note(:'G1', 'x', :'P1', null, replace(:'TH1', '.webp', '.jpg')))->>'error' = 'photo_not_uploaded');
select pg_temp.chk('T4 thumb cannot equal the photo', (public.update_game_note(:'G1', 'x', :'P1', null, :'P1'))->>'reason' = 'thumb_path');
select pg_temp.chk('T5 thumb must be uploaded first',
  (select r->>'error' = 'photo_not_uploaded' and r->>'reason' = 'thumb_path' from (select public.update_game_note(:'G1', 'x', :'P1', null, :'TH1') r) s));
select pg_temp.chk('T6 table check: thumb in folder, needs photo',
  pg_temp.expect_err('x', $q$update public.game_notes set thumb_path = 'aaaaaaaa-0000-0000-0000-000000000002/a1a1a1a1-1111-4111-8111-111111111111.webp' where game_id = 'aaaaaaaa-0000-0000-0000-000000000001'$q$, '23514') like 'PASS%');
set role authenticated;
select pg_temp.chk('T7 recorder uploads the thumb (folder policy covers it)',
  pg_temp.nrows(format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, auth.uid()::text)', 'game-photos', :'TH1')) = 1);
reset role;
create temp table t_res as select public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1', null, :'TH1') r;
select pg_temp.chk('T8 recorder attaches thumb', (select r->>'thumb_path' = :'TH1' and r->>'photo_path' = :'P1' from t_res));
select pg_temp.chk('T9 get_game_note returns thumb_path, recorder_id, recorder_name',
  (select r->>'thumb_path' = :'TH1' and r->>'recorder_id' = '00000000-0000-0000-0000-0000000000a1' and r->>'recorder_name' = 'Rita'
     from (select public.get_game_note(:'G1') r) s));
select pg_temp.chk('T10 History flags for the recorder: has_note and has_photo',
  (select public.has_note(g) and public.has_photo(g) from public.games g where g.id = :'G1'));
select pg_temp.chk('T11 History flags false on a game without a note',
  (select not public.has_note(g) and not public.has_photo(g) from public.games g where g.id = 'aaaaaaaa-0000-0000-0000-000000000003'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
set role authenticated;
select pg_temp.chk('T12 friend can read the thumb object (inherits folder policy)', (select count(*) = 1 from storage.objects where name = :'TH1'));
select pg_temp.chk('T13 friend cannot delete the thumb', pg_temp.nrows(format('delete from storage.objects where name = %L', :'TH1')) = 0);
reset role;
select pg_temp.chk('T14 get_game_note for a friend: recorder_name, can_edit false',
  (select r->>'recorder_name' = 'Rita' and not (r->>'can_edit')::boolean from (select public.get_game_note(:'G1') r) s));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
set role authenticated;
select pg_temp.chk('T15 non-friend cannot read the thumb object', (select count(*) = 0 from storage.objects where name = :'TH1'));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
set role authenticated;
select pg_temp.chk('T16 group member (not a player) sees the game row but flags are false (no leak)',
  (select count(*) = 1 and bool_and(not has_note and not has_photo)
     from (select public.has_note(g) as has_note, public.has_photo(g) as has_photo from public.games g where g.id = :'G1') s));
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
set role authenticated;
select pg_temp.chk('T17 linked player: flags true via PostgREST-style computed fields',
  (select public.has_note(g) and public.has_photo(g) from public.games g where g.id = :'G1'));
reset role;
select pg_temp.as_user(null);
set role anon;
select pg_temp.expect_err('T18 anon cannot call has_note', $q$select public.has_note(g) from public.games g$q$, '42501');
reset role;

-- ------------------------------------------------------------------ export_my_data (v30 notes)
\set G5 'aaaaaaaa-0000-0000-0000-000000000005'
insert into public.games (id, client_game_id, created_by, game_type, winner, payload) values
 (:'G5','g5','00000000-0000-0000-0000-0000000000c1','hearts','Fay','{"players":[{"name":"Fay"},{"name":"Pat"}]}');
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 (:'G5','00000000-0000-0000-0000-0000000000c1','Fay',9,true,0),
 (:'G5','00000000-0000-0000-0000-0000000000b1','Pat',3,false,1);
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
select pg_temp.chk('X0 Fay notes her own game', (public.update_game_note(:'G5', 'Fay''s night', null))->>'ok' = 'true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
create temp table x_r as select public.export_my_data() as ex;
select pg_temp.chk('X1 recorder export has her note text + photo_path',
  (select g->'note'->>'note' = 'Great comeback by Pat!' and g->'note'->>'photo_path' = :'P1' and (g->'note'->>'is_author')::boolean
     from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = :'G1'));
select pg_temp.chk('X1c export includes is_posted and posted_at', (select (g->>'is_posted')::boolean and g->>'posted_at' is not null from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = :'G1'));
select pg_temp.chk('X1b export includes thumb_path', (select g->'note'->>'thumb_path' = :'TH1'
     from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = :'G1'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
truncate x_r; insert into x_r select public.export_my_data();
select pg_temp.chk('X2 linked player export has notes from games he played (G1, G5), read as not author',
  (select count(*) = 2 and bool_and(not (g->'note'->>'is_author')::boolean) from x_r, jsonb_array_elements(ex->'games') g
    where g->>'id' in (:'G1', :'G5') and g->'note'->>'note' is not null));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
truncate x_r; insert into x_r select public.export_my_data();
select pg_temp.chk('X3 friend export excludes G1 (viewable as a friend, not played) but has her own G5 note',
  (select count(*) = 0 from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = :'G1')
  and (select g->'note'->>'note' = 'Fay''s night' from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = :'G5'));
select pg_temp.chk('X4 friend can still view G1''s note (it is just not exported)', (public.get_game_note(:'G1'))->>'ok' = 'true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1');
truncate x_r; insert into x_r select public.export_my_data();
select pg_temp.chk('X5 non-player export has no G1/G5 and no note on his own un-noted game',
  (select count(*) = 0 from x_r, jsonb_array_elements(ex->'games') g where g->>'id' in (:'G1', :'G5'))
  and (select g->'note' = 'null'::jsonb from x_r, jsonb_array_elements(ex->'games') g where g->>'id' = 'aaaaaaaa-0000-0000-0000-000000000002'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
truncate x_r; insert into x_r select public.export_my_data();
select pg_temp.chk('X6 no URL fields anywhere in the export (no signed/public URLs, no token=)',
  (select ex::text !~* '(signed_?url|"url"|https?://|token=)' from x_r));
select pg_temp.chk('X7 export keeps v29 format and top-level keys',
  (select ex->>'format' = 'tallyit-export-v1' and ex ?& array['profile','favorites','friendships','groups','games','game_requests','community_variations','play_events'] from x_r));
select pg_temp.as_user(null);
select pg_temp.chk('X8 export signature/grants unchanged (1 overload, anon denied, authenticated allowed, SECURITY DEFINER)',
  (select count(*) = 1 and bool_and(prosecdef and pronargs = 0) from pg_proc where proname = 'export_my_data' and pronamespace = 'public'::regnamespace)
  and not has_function_privilege('anon','public.export_my_data()','execute')
  and has_function_privilege('authenticated','public.export_my_data()','execute'));

-- ------------------------------------------------------------------ replace / remove / delete
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
set role authenticated;
insert into storage.objects (bucket_id, name, owner_id) values ('game-photos', :'P1B', auth.uid()::text);
reset role;
create temp table e_res as select public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1B') r;
select pg_temp.chk('E1 replace photo returns old path and queues it (and the old thumb)',
  (select r->>'old_photo_path' = :'P1' and r->>'old_thumb_path' = :'TH1' from e_res)
  and exists (select 1 from public.game_photo_trash where path = :'TH1' and reason = 'replaced')
  and exists (select 1 from public.game_photo_trash where path = :'P1' and reason = 'replaced'));
set role authenticated;
select pg_temp.chk('E2 recorder deletes the old object',
  pg_temp.nrows(format('delete from storage.objects where bucket_id = %L and name = %L', 'game-photos', :'P1')) = 1);
reset role;
select pg_temp.chk('E3 remove photo, keep note',
  (select r->>'photo_path' is null and r->>'note' = 'Great comeback by Pat!' and r->>'old_photo_path' = :'P1B'
     from (select public.update_game_note(:'G1', 'Great comeback by Pat!', null) r) s));
truncate e_res; insert into e_res select public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1B');
select pg_temp.chk('E4 re-attach a queued photo removes it from the trash',
  (select r->>'ok' = 'true' from e_res) and not exists (select 1 from public.game_photo_trash where path = :'P1B'));
set role authenticated;
select pg_temp.chk('E4a recorder uploads two more thumbs', pg_temp.nrows(format('insert into storage.objects (bucket_id, name, owner_id) values (%L, %L, auth.uid()::text), (%L, %L, auth.uid()::text)', 'game-photos', :'TH2', 'game-photos', :'TH3')) = 2);
reset role;
select pg_temp.chk('E4b attach thumb TH2', (public.update_game_note(:'G1', 'Great comeback by Pat!', :'P1B', null, :'TH2'))->>'thumb_path' = :'TH2');
truncate e_res; insert into e_res select public.update_game_note(:'G1', '  ', null);
select pg_temp.chk('E5 clearing note and photo deletes the row and queues the photo',
  (select r->>'ok' = 'true' from e_res)
  and not exists (select 1 from public.game_notes where game_id = :'G1')
  and exists (select 1 from public.game_photo_trash where path = :'P1B' and reason = 'note_deleted')
  and exists (select 1 from public.game_photo_trash where path = :'TH2' and reason = 'note_deleted'));
select pg_temp.chk('E6 not_found for unknown game', (public.update_game_note('aaaaaaaa-0000-0000-0000-0000000000ff', 'x', null))->>'error' = 'not_found');
-- game deletion cascades the note and queues its photo
select pg_temp.chk('E7 set note again (with thumb TH3)', (public.update_game_note(:'G1', 'again', :'P1B', null, :'TH3'))->>'ok' = 'true');
delete from public.games where id = :'G1';
select pg_temp.chk('E8 deleting the game removes its note and queues the photo',
  not exists (select 1 from public.game_notes where game_id = :'G1')
  and exists (select 1 from public.game_photo_trash where path = :'P1B')
  and exists (select 1 from public.game_photo_trash where path = :'TH3'));

-- ------------------------------------------------------------------ v29 account deletion (Ada)
\set P3 'aaaaaaaa-0000-0000-0000-000000000003/55555555-5555-4555-8555-555555555555.webp'
\set P3O 'aaaaaaaa-0000-0000-0000-000000000003/66666666-6666-4666-8666-666666666666.jpg'
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c2');
set role authenticated;
insert into storage.objects (bucket_id, name, owner_id) values
  ('game-photos', :'P3', auth.uid()::text), ('game-photos', :'P3O', auth.uid()::text);   -- P3O: orphan, never referenced
reset role;
select pg_temp.chk('D1 Ada adds note + photo on her shared game', (public.update_game_note('aaaaaaaa-0000-0000-0000-000000000003', 'Ada''s note', :'P3'))->>'ok' = 'true');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
select pg_temp.chk('D2 Pat sees Ada''s note before deletion', (public.get_game_note('aaaaaaaa-0000-0000-0000-000000000003'))->>'note' = 'Ada''s note');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c2');
select pg_temp.chk('D2b Ada posts her shared game', (public.set_game_posted('aaaaaaaa-0000-0000-0000-000000000003', true))->>'ok' = 'true');
create temp table d_res as select public.delete_my_account_prepare('DELETE') as r;
select pg_temp.chk('D2c recorder deletion unposts the games she recorded (is_posted false, posted_at null, created_by null)',
  (select not is_posted and posted_at is null and created_by is null from public.games where id = 'aaaaaaaa-0000-0000-0000-000000000003'));
select pg_temp.chk('D3 prepare ok and returns her photo paths (referenced + orphan)',
  (select (r->>'ok')::boolean and (r->'photo_paths') @> to_jsonb(array[:'P3', :'P3O']) and jsonb_array_length(r->'photo_paths') = 2 from d_res));
select pg_temp.chk('D4 her note text is cleared; shared game kept with created_by null',
  not exists (select 1 from public.game_notes where game_id = 'aaaaaaaa-0000-0000-0000-000000000003')
  and (select created_by is null from public.games where id = 'aaaaaaaa-0000-0000-0000-000000000003'));
select pg_temp.chk('D5 v29 fields still returned (anonymized_games)', (select (r->>'anonymized_games')::int = 1 from d_res));
select pg_temp.chk('D6 retry returns the same paths until the Edge Function removes them',
  (public.delete_my_account_prepare('DELETE'))->'photo_paths' = (select r->'photo_paths' from d_res));
-- Edge Function (service role) removes objects then the trash rows
delete from storage.objects where name in (:'P3', :'P3O');
delete from public.game_photo_trash where owner_id = '00000000-0000-0000-0000-0000000000c2';
select pg_temp.chk('D7 after cleanup a retry returns no paths', jsonb_array_length((public.delete_my_account_prepare('DELETE'))->'photo_paths') = 0);
select pg_temp.as_user(null);
delete from auth.users where id = '00000000-0000-0000-0000-0000000000c2';
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000c2';
select pg_temp.chk('D8 profile removal after prepare succeeds', not exists (select 1 from public.profiles where id = '00000000-0000-0000-0000-0000000000c2'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c2');
select pg_temp.chk('D8b deleted account: export n/a (no profile, no games, no notes)',
  (select ex->'profile' = 'null'::jsonb and ex->'games' = '[]'::jsonb from (select public.export_my_data() ex) s));
select pg_temp.as_user(null);

-- Eli is removed straight from profiles (dashboard path, no RPC): the trigger still clears notes
\set P4 'aaaaaaaa-0000-0000-0000-000000000004/77777777-7777-4777-8777-777777777777.webp'
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d2');
insert into storage.objects (bucket_id, name, owner_id) values ('game-photos', :'P4', '00000000-0000-0000-0000-0000000000d2');
select pg_temp.chk('D9 Eli adds note + photo', (public.update_game_note('aaaaaaaa-0000-0000-0000-000000000004', 'Eli''s note', :'P4'))->>'ok' = 'true');
select pg_temp.as_user(null);
delete from public.profiles where id = '00000000-0000-0000-0000-0000000000d2';
select pg_temp.chk('D10 direct profile delete clears his note and queues his photo',
  not exists (select 1 from public.game_notes where game_id = 'aaaaaaaa-0000-0000-0000-000000000004')
  and exists (select 1 from public.game_photo_trash where path = :'P4' and owner_id = '00000000-0000-0000-0000-0000000000d2')
  and exists (select 1 from public.games where id = 'aaaaaaaa-0000-0000-0000-000000000004'));
select pg_temp.chk('D11 Pat (other player) keeps the game rows', (select count(*) from public.game_participants where user_id = '00000000-0000-0000-0000-0000000000b1') = 3);  -- G3, G4, G5

-- ------------------------------------------------------------------ cap upgrade 1000 -> 500 on re-apply
select pg_temp.as_user(null);
alter table public.game_notes drop constraint game_notes_note_len;
alter table public.game_notes add constraint game_notes_note_len check (note is null or char_length(note) between 1 and 1000);
insert into public.games (id, client_game_id, created_by, game_type) values ('aaaaaaaa-0000-0000-0000-0000000000c9','cap','00000000-0000-0000-0000-0000000000a1','hearts');
insert into public.game_notes (game_id, author_id, note) values ('aaaaaaaa-0000-0000-0000-0000000000c9','00000000-0000-0000-0000-0000000000a1', repeat('L', 600));
select pg_temp.chk('CAP1 with a 600-char row, adding the 500 constraint fails with 23514 (apply would roll back)',
  pg_temp.expect_err('x', $q$alter table public.game_notes drop constraint game_notes_note_len, add constraint game_notes_note_len check (note is null or char_length(note) between 1 and 500)$q$, '23514') like 'PASS%');
delete from public.games where id = 'aaaaaaaa-0000-0000-0000-0000000000c9';
\ir ../supabase_v30_game_notes.sql
\pset tuples_only on
\pset format unaligned
select pg_temp.chk('CAP2 re-applying v30 over an old 1000-char constraint replaces it with 500',
  (select pg_get_constraintdef(oid) like '%500)%' and pg_get_constraintdef(oid) not like '%1000%'
     from pg_constraint where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_note_len'));
select pg_temp.chk('CAP3 and the table rejects 501 again',
  pg_temp.expect_err('x', $q$insert into public.game_notes (game_id, author_id, note) select id, created_by, repeat('z', 501) from public.games where not exists (select 1 from public.game_notes n where n.game_id = games.id) limit 1$q$, '23514') like 'PASS%');
