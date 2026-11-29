\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v29 account deletion scenarios. Prereq: stub + social..v28 (pgcrypto) + v29 (see tests/run_v29_sql.sh).
-- Each check prints "PASS: ..." or "FAIL: ...".
-- Cast: A Alice (deletes her account), B Bob (friend), C Cara, D Dan (stranger),
--       R admin, E Eve (removed straight from auth.users with no RPC call).
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;

-- p_amr_age_s: seconds since the sign-in recorded in the token's amr claim (null = no amr claim)
create or replace function pg_temp.as_user(p uuid, p_email text default null, p_amr_age_s int default null) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims',
    case when p is null then '{}'
    else jsonb_strip_nulls(jsonb_build_object('sub', p, 'role', 'authenticated', 'email', p_email,
           'iat', extract(epoch from now())::bigint,
           'amr', case when p_amr_age_s is null then null
                  else jsonb_build_array(jsonb_build_object('method', 'oauth', 'timestamp', extract(epoch from now())::bigint - p_amr_age_s)) end))::text
    end, false);
end $$;

create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']';
end $$;

-- fingerprint of everything that belongs to user p (used for "unchanged" checks)
create or replace function pg_temp.fp(p uuid) returns text language sql as $$
  select md5(concat_ws('|',
    (select count(*) from public.game_participants where user_id = p),
    (select count(*) from public.games where created_by = p),
    (select count(*) from public.groups where created_by = p),
    (select count(*) from public.group_members where user_id = p),
    (select count(*) from public.friendships where requester_id = p or addressee_id = p),
    (select count(*) from public.user_favorites where user_id = p),
    (select count(*) from public.game_participant_links where user_id = p),
    (select count(*) from public.game_requests where requester_id = p),
    (select count(*) from public.game_play_events where user_id = p),
    (select string_agg(display_name, ',' order by id) from public.game_participants where user_id = p),
    (select count(*) from public.games)))
$$;

-- ------------------------------------------------------------------ seed (superuser)
insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000000a1','alice@example.com', now() - interval '2 hours'),
 ('00000000-0000-0000-0000-0000000000b1','bob@example.com',   now()),
 ('00000000-0000-0000-0000-0000000000c1','cara@example.com',  now()),
 ('00000000-0000-0000-0000-0000000000d1','dan@example.com',   now() - interval '3 hours'),
 ('00000000-0000-0000-0000-0000000000e1','randw50@gmail.com', now()),
 ('00000000-0000-0000-0000-0000000000f1','eve@example.com',   now());
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000000a1','Alice A','alice@example.com','ALIC-0001'),
 ('00000000-0000-0000-0000-0000000000b1','Bob B','bob@example.com','BOBB-0002'),
 ('00000000-0000-0000-0000-0000000000c1','Cara C','cara@example.com','CARA-0003'),
 ('00000000-0000-0000-0000-0000000000d1','Dan D','dan@example.com','DAND-0004'),
 ('00000000-0000-0000-0000-0000000000e1','Rand W','randw50@gmail.com','RAND-0005'),
 ('00000000-0000-0000-0000-0000000000f1','Eve E','eve@example.com','EVEE-0006')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email, friend_code = excluded.friend_code;

insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000a1','00000000-0000-0000-0000-0000000000b1','accepted'),
 ('00000000-0000-0000-0000-0000000000c1','00000000-0000-0000-0000-0000000000a1','pending'),
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000c1','accepted'),
 ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-0000000000b1','accepted');

-- groups. grp1: Alice's, Cara inserted first but joined later than Bob -> Bob is the successor.
insert into public.groups (id, name, created_by) values
 ('99999999-0000-0000-0000-000000000001','Friday Night','00000000-0000-0000-0000-0000000000a1'),
 ('99999999-0000-0000-0000-000000000002','Alice Solo','00000000-0000-0000-0000-0000000000a1'),
 ('99999999-0000-0000-0000-000000000003','Cara Crew','00000000-0000-0000-0000-0000000000c1'),
 ('99999999-0000-0000-0000-000000000004','Eve Club','00000000-0000-0000-0000-0000000000f1');
insert into public.group_members (group_id, user_id, role, joined_at) values
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','owner',  now() - interval '30 days'),
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000c1','member', now() - interval '5 days'),
 ('99999999-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','member', now() - interval '20 days'),
 ('99999999-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a1','owner',  now() - interval '9 days'),
 ('99999999-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000c1','owner',  now() - interval '9 days'),
 ('99999999-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000a1','member', now() - interval '8 days'),
 ('99999999-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000f1','owner',  now() - interval '9 days'),
 ('99999999-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000c1','member', now() - interval '8 days');

-- games
--  GS  Alice's catan with Bob (account) and a guest          -> kept, Alice anonymized, created_by null
--  GT  Alice's nertz teams, Bob in Team 2                    -> kept, member anonymized, team label kept
--  GO  Bob's game, Alice linked in by v24, comma tie winner  -> kept under Bob, seat anonymized
--  GX  Alice + a guest only                                  -> deleted
--  GG  Alice + guest, in grp1 (Bob, Cara are members)        -> kept (group members can see it)
--  GE  Eve's game with Bob                                   -> kept after Eve's direct auth delete
insert into public.games (id, client_game_id, created_by, group_id, game_type, target, winner, payload) values
 ('aaaaaaaa-0000-0000-0000-000000000001','gs','00000000-0000-0000-0000-0000000000a1',null,'catan',10,'Alice',
  '{"rounds":[{"by":0,"deltas":[10,8,3]}],"players":[{"name":"Alice","score":10,"userId":"00000000-0000-0000-0000-0000000000a1","isSelf":true},{"name":"Bob","score":8,"userId":"00000000-0000-0000-0000-0000000000b1"},{"name":"Gus","score":3}],"meta":{"note":"alice@example.com"}}'),
 ('aaaaaaaa-0000-0000-0000-000000000002','gt','00000000-0000-0000-0000-0000000000a1',null,'nertz',100,'Team 1',
  '{"rounds":[],"players":[{"name":"Team 1","score":100,"members":[{"name":"Alice","user_id":"00000000-0000-0000-0000-0000000000a1"},{"name":"Kim"}]},{"name":"Team 2","score":80,"members":[{"name":"Bob","user_id":"00000000-0000-0000-0000-0000000000b1"},{"name":"Zed"}]}],"meta":{"nzRoster":[{"name":"Alice","userId":"00000000-0000-0000-0000-0000000000a1","isSelf":true},{"name":"Kim","userId":null}]}}'),
 ('aaaaaaaa-0000-0000-0000-000000000003','go','00000000-0000-0000-0000-0000000000b1',null,'hearts',null,'Alice, Bob',
  '{"rounds":[],"players":[{"name":"Bob","score":20,"userId":"00000000-0000-0000-0000-0000000000b1","isSelf":true},{"name":"Alice","score":20}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000004','gx','00000000-0000-0000-0000-0000000000a1',null,'flip7',200,'Alice',
  '{"rounds":[],"players":[{"name":"Alice","score":200,"userId":"00000000-0000-0000-0000-0000000000a1"},{"name":"Gus","score":50}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000005','gg','00000000-0000-0000-0000-0000000000a1','99999999-0000-0000-0000-000000000001','qwirkle',null,'Gus',
  '{"rounds":[],"players":[{"name":"Alice","score":10,"userId":"00000000-0000-0000-0000-0000000000a1"},{"name":"Gus","score":30}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000006','ge','00000000-0000-0000-0000-0000000000f1','99999999-0000-0000-0000-000000000004','catan',10,'Eve',
  '{"rounds":[],"players":[{"name":"Eve","score":10,"userId":"00000000-0000-0000-0000-0000000000f1"},{"name":"Bob","score":7,"userId":"00000000-0000-0000-0000-0000000000b1"}]}');
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','Alice',10,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000b1','Bob',8,false,1),
 ('aaaaaaaa-0000-0000-0000-000000000001',null,'Gus',3,false,2),
 ('aaaaaaaa-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a1','Alice',100,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000002',null,'Kim',100,true,1),
 ('aaaaaaaa-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000b1','Bob',80,false,2),
 ('aaaaaaaa-0000-0000-0000-000000000002',null,'Zed',80,false,3),
 ('aaaaaaaa-0000-0000-0000-000000000003','00000000-0000-0000-0000-0000000000b1','Bob',20,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000003',null,'Alice',20,true,1),
 ('aaaaaaaa-0000-0000-0000-000000000004','00000000-0000-0000-0000-0000000000a1','Alice',200,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000004',null,'Gus',50,false,1),
 ('aaaaaaaa-0000-0000-0000-000000000005','00000000-0000-0000-0000-0000000000a1','Alice',10,false,0),
 ('aaaaaaaa-0000-0000-0000-000000000005',null,'Gus',30,true,1),
 ('aaaaaaaa-0000-0000-0000-000000000006','00000000-0000-0000-0000-0000000000f1','Eve',10,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000006','00000000-0000-0000-0000-0000000000b1','Bob',7,false,1);

insert into public.user_favorites (user_id, game_key, sort_order) values
 ('00000000-0000-0000-0000-0000000000a1','catan',0), ('00000000-0000-0000-0000-0000000000a1','nertz',1),
 ('00000000-0000-0000-0000-0000000000b1','hearts',0);
insert into public.score_history (user_id) values ('00000000-0000-0000-0000-0000000000a1');
insert into public.game_requests (game_name, requester_id, requester_email, status) values
 ('Wingspan','00000000-0000-0000-0000-0000000000a1','alice@example.com','built'),
 ('Azul','00000000-0000-0000-0000-0000000000b1','bob@example.com','new');
insert into public.community_variations (game_key, slug, name, author_id, author_name) values
 ('catan','alice-rules','Alice Rules','00000000-0000-0000-0000-0000000000a1','Alice A');
insert into public.game_play_events (game_key, user_id) values
 ('catan','00000000-0000-0000-0000-0000000000a1'), ('hearts','00000000-0000-0000-0000-0000000000b1');
select set_config('tallyit.v26_edit','on', false);
update public.games set edited_by = '00000000-0000-0000-0000-0000000000a1', edited_at = now() where id = 'aaaaaaaa-0000-0000-0000-000000000001';
select set_config('tallyit.v26_edit','', false);

-- Bob links Alice into his game GO; Alice issues a claim token for the guest Gus in GS (v24 RPCs)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select pg_temp.chk('seed: Bob links Alice into GO', (public.link_game_participant('aaaaaaaa-0000-0000-0000-000000000003','Alice','00000000-0000-0000-0000-0000000000a1')->>'ok')::boolean);
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com');
set role authenticated;
select pg_temp.chk('seed: Alice creates a claim for Gus in GS', (public.create_participant_claim('aaaaaaaa-0000-0000-0000-000000000001','Gus')->>'ok')::boolean);
reset role;
select pg_temp.chk('seed: GO participant row now carries Alice id',
  exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000003' and user_id='00000000-0000-0000-0000-0000000000a1'));

-- ------------------------------------------------------------------ schema
select pg_temp.chk('schema: games.created_by FK is ON DELETE SET NULL',
  (select confdeltype from pg_constraint where contype='f' and conrelid='public.games'::regclass and confrelid='public.profiles'::regclass
     and conkey = array[(select attnum from pg_attribute where attrelid='public.games'::regclass and attname='created_by')]) = 'n');
select pg_temp.chk('schema: groups.created_by FK is ON DELETE SET NULL',
  (select confdeltype from pg_constraint where contype='f' and conrelid='public.groups'::regclass and confrelid='public.profiles'::regclass
     and conkey = array[(select attnum from pg_attribute where attrelid='public.groups'::regclass and attname='created_by')]) = 'n');
select pg_temp.chk('schema: exactly one creator FK per table after 3 applies',
  (select count(*) from pg_constraint where contype='f' and conrelid in ('public.games'::regclass,'public.groups'::regclass)
     and confrelid='public.profiles'::regclass and conkey = array[(select attnum from pg_attribute where attrelid=conrelid and attname='created_by')]) = 2);
select pg_temp.chk('schema: creator columns nullable',
  (select count(*) from information_schema.columns where table_schema='public' and column_name='created_by'
     and table_name in ('games','groups') and is_nullable='YES') = 2);
select pg_temp.chk('schema: game_participants.deleted_at is nullable timestamptz',
  exists (select 1 from information_schema.columns
           where table_schema='public' and table_name='game_participants'
             and column_name='deleted_at' and data_type='timestamp with time zone' and is_nullable='YES'));
select pg_temp.chk('schema: one v28 trigger on profiles',
  (select count(*) from pg_trigger where tgrelid='public.profiles'::regclass and tgname='trg_v29_profiles_anonymize') = 1);
select pg_temp.chk('grants: anon cannot execute prepare/export',
  not has_function_privilege('anon','public.delete_my_account_prepare(text)','execute')
  and not has_function_privilege('anon','public.export_my_data()','execute'));
select pg_temp.chk('grants: authenticated can execute prepare/export',
  has_function_privilege('authenticated','public.delete_my_account_prepare(text)','execute')
  and has_function_privilege('authenticated','public.export_my_data()','execute'));
select pg_temp.chk('grants: clients cannot execute the internal anonymizer',
  not has_function_privilege('authenticated','public._v29_anonymize_user(uuid)','execute')
  and not has_function_privilege('anon','public._v29_anonymize_user(uuid)','execute'));
select pg_temp.chk('api: prepare takes no user argument (acts on auth.uid() only)',
  (select pronargs from pg_proc where proname='delete_my_account_prepare' and pronamespace='public'::regnamespace) = 1
  and (select count(*) from pg_proc where proname='delete_my_account_prepare' and pronamespace='public'::regnamespace) = 1);

select pg_temp.fp('00000000-0000-0000-0000-0000000000a1') as fp_a0 \gset
select pg_temp.fp('00000000-0000-0000-0000-0000000000b1') as fp_b0 \gset

-- ------------------------------------------------------------------ denied paths
select pg_temp.as_user(null);
set role anon;
select pg_temp.expect_err('anon: prepare denied', $q$select public.delete_my_account_prepare('DELETE')$q$, '42501');
select pg_temp.expect_err('anon: export denied', $q$select public.export_my_data()$q$, '42501');
reset role;
set role authenticated;
select pg_temp.chk('no JWT: prepare -> not_signed_in', public.delete_my_account_prepare('DELETE')->>'error' = 'not_signed_in');
select pg_temp.chk('no JWT: export -> not_signed_in', public.export_my_data()->>'error' = 'not_signed_in');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com', 5);
set role authenticated;
select pg_temp.expect_err('Bob: cannot call the anonymizer for Alice', $q$select public._v29_anonymize_user('00000000-0000-0000-0000-0000000000a1')$q$, '42501');
select pg_temp.expect_err('Bob: cannot pass a user id to prepare', $q$select public.delete_my_account_prepare('DELETE', '00000000-0000-0000-0000-0000000000a1'::uuid)$q$, '42883');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000e1','randw50@gmail.com', 5);
set role authenticated;
select pg_temp.chk('admin: prepare -> forbidden', public.delete_my_account_prepare('DELETE')->>'error' = 'forbidden');
reset role;
select pg_temp.chk('admin: admin profile still present',
  exists (select 1 from public.profiles where id='00000000-0000-0000-0000-0000000000e1'));

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', 5);
set role authenticated;
select pg_temp.chk('Alice: missing confirm -> invalid_confirmation', public.delete_my_account_prepare()->>'error' = 'invalid_confirmation');
select pg_temp.chk('Alice: lower-case delete -> invalid_confirmation', public.delete_my_account_prepare('delete')->>'error' = 'invalid_confirmation');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', 3600);
set role authenticated;
select pg_temp.chk('Alice: sign-in 1h ago (amr), last_sign_in 2h ago -> reauth_required', public.delete_my_account_prepare('DELETE')->>'error' = 'reauth_required');
reset role;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', null);
set role authenticated;
select pg_temp.chk('Alice: fresh iat alone does not count as a recent sign-in', public.delete_my_account_prepare('DELETE')->>'error' = 'reauth_required');
reset role;
select pg_temp.chk('denied calls changed nothing for Alice', pg_temp.fp('00000000-0000-0000-0000-0000000000a1') = :'fp_a0');

-- Dan (stranger, fresh amr) deletes his own data: Alice and Bob are untouched
select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1','dan@example.com', 30);
set role authenticated;
select pg_temp.chk('Dan: prepare ok for himself', (public.delete_my_account_prepare('DELETE')->>'ok')::boolean);
reset role;
select pg_temp.chk('Dan''s call did not touch Alice', pg_temp.fp('00000000-0000-0000-0000-0000000000a1') = :'fp_a0');
select pg_temp.chk('Dan''s call did not touch Bob', pg_temp.fp('00000000-0000-0000-0000-0000000000b1') = :'fp_b0');

-- ------------------------------------------------------------------ export
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', 5);
set role authenticated;
select public.export_my_data() as ex \gset
reset role;
select pg_temp.chk('export: ok + own profile', (:'ex'::jsonb->>'ok')::boolean and :'ex'::jsonb#>>'{profile,display_name}' = 'Alice A');
select pg_temp.chk('export: 5 games (GS GT GO GX GG)', jsonb_array_length(:'ex'::jsonb->'games') = 5);
select pg_temp.chk('export: favorites, friendships, groups, requests, variations, plays',
  jsonb_array_length(:'ex'::jsonb->'favorites') = 2 and jsonb_array_length(:'ex'::jsonb->'friendships') = 2
  and jsonb_array_length(:'ex'::jsonb->'groups') = 3 and jsonb_array_length(:'ex'::jsonb->'game_requests') = 1
  and jsonb_array_length(:'ex'::jsonb->'community_variations') = 1 and jsonb_array_length(:'ex'::jsonb->'play_events') = 1);
select pg_temp.chk('export: no other user''s email or id leaks (outside game payloads)',
  position('bob@example.com' in (:'ex'::jsonb - 'games')::text) = 0
  and position('00000000-0000-0000-0000-0000000000b1' in (:'ex'::jsonb - 'games')::text) = 0
  and position('bob@example.com' in (:'ex'::jsonb->'games')::text) = 0);

-- ------------------------------------------------------------------ Alice deletes (recent sign-in via last_sign_in_at)
update auth.users set last_sign_in_at = now() - interval '2 minutes' where id = '00000000-0000-0000-0000-0000000000a1';
select count(*) as games_before from public.games \gset
select count(*) as bob_rows_before from public.game_participants where user_id = '00000000-0000-0000-0000-0000000000b1' \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', null);
set role authenticated;
select public.delete_my_account_prepare('DELETE') as res \gset
reset role;
select pg_temp.chk('prepare: ok (recent last_sign_in_at)', (:'res'::jsonb->>'ok')::boolean);
select pg_temp.chk('prepare: counts deleted=1 anonymized=4 transferred=1 deleted_groups=1',
  (:'res'::jsonb->>'deleted_games')::int = 1 and (:'res'::jsonb->>'anonymized_games')::int = 4
  and (:'res'::jsonb->>'transferred_groups')::int = 1 and (:'res'::jsonb->>'deleted_groups')::int = 1);

-- friend's History survives
select pg_temp.chk('GS: game row kept', exists (select 1 from public.games where id='aaaaaaaa-0000-0000-0000-000000000001'));
select pg_temp.chk('GS: all 3 participant rows kept, scores unchanged',
  (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000001') = 3
  and (select sum(score) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000001') = 21);
select pg_temp.chk('GS: Alice seat -> Deleted player, user_id null, deleted_at set, still winner',
  exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000001' and seat_order=0
          and user_id is null and display_name='Deleted player' and score=10 and is_winner and deleted_at is not null));
select pg_temp.chk('GS: Bob seat untouched',
  exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000001'
          and user_id='00000000-0000-0000-0000-0000000000b1' and display_name='Bob'));
select pg_temp.chk('GS: payload has no Alice id, name replaced, Bob kept',
  (select position('00000000-0000-0000-0000-0000000000a1' in payload::text) = 0
      and payload#>>'{players,0,name}' = 'Deleted player' and payload#>>'{players,0,isSelf}' = 'false'
      and payload#>>'{players,1,name}' = 'Bob' and payload#>>'{players,1,userId}' = '00000000-0000-0000-0000-0000000000b1'
      and payload#>>'{players,2,name}' = 'Gus' and payload#>'{rounds}' = '[{"by":0,"deltas":[10,8,3]}]'::jsonb
   from public.games where id='aaaaaaaa-0000-0000-0000-000000000001'));
select pg_temp.chk('GS: winner label -> Deleted player, created_by and edited_by null',
  (select winner = 'Deleted player' and created_by is null and edited_by is null and edited_at is not null
   from public.games where id='aaaaaaaa-0000-0000-0000-000000000001'));
select pg_temp.chk('GS: Alice claim token removed', not exists (select 1 from public.participant_claims where game_id='aaaaaaaa-0000-0000-0000-000000000001'));

select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select pg_temp.chk('Bob: still sees GS, GT, GO in History (RLS)',
  (select count(*) from public.games where id in ('aaaaaaaa-0000-0000-0000-000000000001','aaaaaaaa-0000-0000-0000-000000000002','aaaaaaaa-0000-0000-0000-000000000003')) = 3);
select pg_temp.chk('Bob: get_game_detail(GS) ok, not owner',
  (public.get_game_detail('aaaaaaaa-0000-0000-0000-000000000001')->>'ok')::boolean
  and coalesce((public.get_game_detail('aaaaaaaa-0000-0000-0000-000000000001')#>>'{game,can_edit}')::boolean, false) = false);
select pg_temp.chk('Bob: cannot edit the orphaned GS (forbidden)',
  public.update_game_record('aaaaaaaa-0000-0000-0000-000000000001', '{"players":[]}'::jsonb, null)->>'error' = 'forbidden');
reset role;

select pg_temp.chk('GT: team member anonymized, team label and guest kept',
  (select payload#>>'{players,0,name}' = 'Team 1' and payload#>>'{players,0,members,0,name}' = 'Deleted player'
      and payload#>>'{players,0,members,1,name}' = 'Kim' and payload#>>'{players,1,members,0,name}' = 'Bob'
      and payload#>>'{meta,nzRoster,0,name}' = 'Deleted player' and payload#>>'{meta,nzRoster,1,name}' = 'Kim'
      and position('00000000-0000-0000-0000-0000000000a1' in payload::text) = 0 and winner = 'Team 1'
   from public.games where id='aaaaaaaa-0000-0000-0000-000000000002'));
select pg_temp.chk('GT: 4 participant rows, Alice row anonymized',
  (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000002') = 4
  and exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000002' and seat_order=0 and display_name='Deleted player' and user_id is null and deleted_at is not null));
select pg_temp.chk('GO: Bob''s game keeps creator, tie winner -> "Deleted player, Bob"',
  (select created_by = '00000000-0000-0000-0000-0000000000b1' and winner = 'Deleted player, Bob'
      and payload#>>'{players,1,name}' = 'Deleted player' and payload#>>'{players,0,name}' = 'Bob'
   from public.games where id='aaaaaaaa-0000-0000-0000-000000000003'));
select pg_temp.chk('GO: Alice v24 link removed, seat anonymized',
  not exists (select 1 from public.game_participant_links where user_id='00000000-0000-0000-0000-0000000000a1')
  and exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000003' and seat_order=1 and display_name='Deleted player' and user_id is null and deleted_at is not null));
select pg_temp.chk('GX: game only Alice was in is deleted (with its participants)',
  not exists (select 1 from public.games where id='aaaaaaaa-0000-0000-0000-000000000004')
  and not exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000004'));
select pg_temp.chk('GG: group game kept for the group, creator null',
  (select created_by is null and group_id = '99999999-0000-0000-0000-000000000001' from public.games where id='aaaaaaaa-0000-0000-0000-000000000005'));
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1','cara@example.com');
set role authenticated;
select pg_temp.chk('Cara: still sees GG through the group', exists (select 1 from public.games where id='aaaaaaaa-0000-0000-0000-000000000005'));
reset role;

-- groups
select pg_temp.chk('grp1: transferred to longest-standing member Bob (owner role)',
  (select created_by from public.groups where id='99999999-0000-0000-0000-000000000001') = '00000000-0000-0000-0000-0000000000b1'
  and exists (select 1 from public.group_members where group_id='99999999-0000-0000-0000-000000000001' and user_id='00000000-0000-0000-0000-0000000000b1' and role='owner'));
select pg_temp.chk('grp1: Cara still a member, Alice gone',
  exists (select 1 from public.group_members where group_id='99999999-0000-0000-0000-000000000001' and user_id='00000000-0000-0000-0000-0000000000c1' and role='member')
  and not exists (select 1 from public.group_members where user_id='00000000-0000-0000-0000-0000000000a1'));
select pg_temp.chk('grp2: Alice''s solo group deleted', not exists (select 1 from public.groups where id='99999999-0000-0000-0000-000000000002'));
select pg_temp.chk('grp3: Cara''s group intact', (select created_by from public.groups where id='99999999-0000-0000-0000-000000000003') = '00000000-0000-0000-0000-0000000000c1');

-- everything else
select pg_temp.chk('friendships: Alice''s gone, Bob-Cara kept',
  not exists (select 1 from public.friendships where '00000000-0000-0000-0000-0000000000a1' in (requester_id, addressee_id))
  and exists (select 1 from public.friendships where requester_id='00000000-0000-0000-0000-0000000000b1' and addressee_id='00000000-0000-0000-0000-0000000000c1'));
select pg_temp.chk('favorites + score_history: Alice''s gone, Bob''s kept',
  not exists (select 1 from public.user_favorites where user_id='00000000-0000-0000-0000-0000000000a1')
  and exists (select 1 from public.user_favorites where user_id='00000000-0000-0000-0000-0000000000b1')
  and not exists (select 1 from public.score_history where user_id='00000000-0000-0000-0000-0000000000a1'));
select pg_temp.chk('game_requests: Alice''s request kept without id/email, Bob''s untouched',
  exists (select 1 from public.game_requests where game_name='Wingspan' and requester_id is null and requester_email is null)
  and exists (select 1 from public.game_requests where game_name='Azul' and requester_email='bob@example.com'));
select pg_temp.chk('community_variations: kept, author anonymized',
  exists (select 1 from public.community_variations where slug='alice-rules' and author_id is null and author_name='Deleted player'));
select pg_temp.chk('play events: count kept, Alice id removed',
  (select count(*) from public.game_play_events) = 2 and not exists (select 1 from public.game_play_events where user_id='00000000-0000-0000-0000-0000000000a1'));
select pg_temp.chk('no row anywhere still names Alice''s id in games',
  not exists (select 1 from public.games where position('00000000-0000-0000-0000-0000000000a1' in payload::text) > 0 or created_by='00000000-0000-0000-0000-0000000000a1' or edited_by='00000000-0000-0000-0000-0000000000a1'));
select pg_temp.chk('Bob''s participant rows unchanged', (select count(*) from public.game_participants where user_id='00000000-0000-0000-0000-0000000000b1') = :bob_rows_before);
select pg_temp.chk('only GX removed from games', (select count(*) from public.games) = :games_before - 1);

select pg_temp.as_user('00000000-0000-0000-0000-0000000000a1','alice@example.com', 5);
set role authenticated;
select pg_temp.chk('prepare again: ok and a no-op',
  (select (r->>'ok')::boolean and (r->>'deleted_games')::int = 0 and (r->>'anonymized_seats')::int = 0
          and (r->>'transferred_groups')::int = 0 from (select public.delete_my_account_prepare('DELETE') r) s));
reset role;

-- ------------------------------------------------------------------ Edge Function step: remove the auth user
select count(*) as games_mid from public.games \gset
select count(*) as parts_mid from public.game_participants \gset
delete from auth.users where id = '00000000-0000-0000-0000-0000000000a1';
select pg_temp.chk('auth delete (Alice): profile gone', not exists (select 1 from public.profiles where id='00000000-0000-0000-0000-0000000000a1'));
select pg_temp.chk('auth delete (Alice): no game or participant rows lost',
  (select count(*) from public.games) = :games_mid and (select count(*) from public.game_participants) = :parts_mid);
select pg_temp.chk('auth delete (Alice): grp1 still exists under Bob',
  (select created_by from public.groups where id='99999999-0000-0000-0000-000000000001') = '00000000-0000-0000-0000-0000000000b1');

-- ------------------------------------------------------------------ deleted_at contract (Manager 2026-11-28)
-- Living guest named 'Deleted player' stays editable/claimable; a deleted seat is locked
-- by deleted_at, not by the display name; omit keeps the locked row; a living user whose
-- name_key is 'deleted player' cannot attach to a deleted seat.

select id::text as go_alice from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-000000000003' and seat_order=1 \gset
select id::text as go_bob from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-000000000003' and user_id='00000000-0000-0000-0000-0000000000b1' \gset
select score::text as go_alice_score, is_winner::text as go_alice_win, seat_order::text as go_alice_seat,
       deleted_at::text as go_alice_del
  from public.game_participants where id = :'go_alice'::uuid \gset
select score::text as go_bob_score from public.game_participants where id = :'go_bob'::uuid \gset

select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.get_game_detail('aaaaaaaa-0000-0000-0000-000000000003') as d_go \gset
reset role;

select pg_temp.chk('detail: deleted seat exposes ISO deleted_at, not a name-derived flag',
  (select (x->>'display_name') = 'Deleted player' and x->>'user_id' is null and x->>'deleted_at' is not null
        and (x->>'deleted_at')::timestamptz = (select deleted_at from public.game_participants where id=:'go_alice'::uuid)
   from jsonb_array_elements(:'d_go'::jsonb#>'{game,participants}') x
   where x->>'id' = :'go_alice'));
select pg_temp.chk('detail: living seat has deleted_at null',
  (select x->>'deleted_at' is null and x->>'user_id' = '00000000-0000-0000-0000-0000000000b1'
   from jsonb_array_elements(:'d_go'::jsonb#>'{game,participants}') x
   where x->>'id' = :'go_bob'));
select pg_temp.chk('detail: players[] carries deleted_at from the participant row',
  (select (x->>'name') = 'Deleted player' and x->>'deleted_at' is not null
   from jsonb_array_elements(:'d_go'::jsonb#>'{game,players}') x
   where x->>'name' = 'Deleted player'));

-- owner tries to change the locked seat
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 8, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', 1, 'display_name', 'Alice again',
                         'score', 99, 'is_winner', false)
    ))) as ed_rename \gset
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 8, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', 1, 'display_name', 'Deleted player',
                         'score', 50, 'is_winner', true)
    ))) as ed_score \gset
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 8, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', 1, 'display_name', 'Deleted player',
                         'score', (:'go_alice_score')::numeric, 'is_winner', false)
    ))) as ed_win \gset
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 1, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 8, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', 0, 'display_name', 'Deleted player',
                         'score', (:'go_alice_score')::numeric, 'is_winner', true)
    ))) as ed_seat \gset
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 8, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', 1, 'display_name', 'Deleted player',
                         'score', (:'go_alice_score')::numeric, 'is_winner', true,
                         'user_id', '00000000-0000-0000-0000-0000000000c1')
    ))) as ed_relink \gset
reset role;

select pg_temp.chk('edit: rename locked seat -> seat_deleted',
  :'ed_rename'::jsonb->>'ok' = 'false' and :'ed_rename'::jsonb->>'error' = 'seat_deleted'
  and :'ed_rename'::jsonb->>'participant_id' = :'go_alice');
select pg_temp.chk('edit: change locked score -> seat_deleted',
  :'ed_score'::jsonb->>'ok' = 'false' and :'ed_score'::jsonb->>'error' = 'seat_deleted');
select pg_temp.chk('edit: clear locked is_winner -> seat_deleted',
  :'ed_win'::jsonb->>'ok' = 'false' and :'ed_win'::jsonb->>'error' = 'seat_deleted');
select pg_temp.chk('edit: reorder locked seat -> seat_deleted',
  :'ed_seat'::jsonb->>'ok' = 'false' and :'ed_seat'::jsonb->>'error' = 'seat_deleted');
select pg_temp.chk('edit: reassign locked user_id -> seat_deleted',
  :'ed_relink'::jsonb->>'ok' = 'false' and :'ed_relink'::jsonb->>'error' = 'seat_deleted');
select pg_temp.chk('edit: failed locked edits left the seat exactly as stored',
  (select display_name='Deleted player' and user_id is null and score = :'go_alice_score'::numeric
        and is_winner = :'go_alice_win'::boolean and seat_order = :'go_alice_seat'::int
        and deleted_at = :'go_alice_del'::timestamptz
   from public.game_participants where id=:'go_alice'::uuid)
  and (select display_name='Bob' and score=:'go_bob_score'::numeric and user_id='00000000-0000-0000-0000-0000000000b1'
       from public.game_participants where id=:'go_bob'::uuid));

-- omit the locked seat; change Bob's score; winner string kept (includes Deleted player)
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 11, 'is_winner', true)
    ))) as ed_omit \gset
reset role;
select pg_temp.chk('edit: omitting locked seat succeeds and the row survives unchanged',
  :'ed_omit'::jsonb->>'ok' = 'true'
  and (select score=11 and display_name='Bob' from public.game_participants where id=:'go_bob'::uuid)
  and (select display_name='Deleted player' and user_id is null and score=:'go_alice_score'::numeric
        and is_winner=:'go_alice_win'::boolean and seat_order=:'go_alice_seat'::int and deleted_at is not null
       from public.game_participants where id=:'go_alice'::uuid)
  and (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000003') = 2);

-- planted name_key link must not refill the locked seat
insert into public.game_participant_links (game_id, name_key, display_name, user_id, linked_by, linked_via)
values ('aaaaaaaa-0000-0000-0000-000000000003', 'deleted player', 'Deleted player',
        '00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000b1', 'creator')
on conflict (game_id, name_key) do update set user_id = excluded.user_id;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 12, 'is_winner', true)
    ))) as ed_refill \gset
reset role;
select pg_temp.chk('edit: post-write link refill skips the locked seat',
  :'ed_refill'::jsonb->>'ok' = 'true'
  and (select user_id is null and deleted_at is not null from public.game_participants where id=:'go_alice'::uuid)
  and (select score=12 from public.game_participants where id=:'go_bob'::uuid));
delete from public.game_participant_links
 where game_id='aaaaaaaa-0000-0000-0000-000000000003' and name_key='deleted player';

-- include locked seat with identical stored fields: ack, no duplicate, no error
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 12, 'is_winner', true),
      jsonb_build_object('id', :'go_alice'::uuid, 'seat_order', :'go_alice_seat'::int, 'display_name', 'Deleted player',
                         'score', :'go_alice_score'::numeric, 'is_winner', :'go_alice_win'::boolean)
    ))) as ed_ack \gset
reset role;
select pg_temp.chk('edit: echoing the locked seat unchanged is accepted, no extra row',
  :'ed_ack'::jsonb->>'ok' = 'true'
  and (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000003') = 2
  and (select user_id is null and score=:'go_alice_score'::numeric from public.game_participants where id=:'go_alice'::uuid));

-- Dropping only the locked winner's name from the winner string, while that seat's
-- stored is_winner is still true, is seat_deleted (not a generic invalid_payload).
select winner as go_winner_before, (select score from public.game_participants where id=:'go_bob'::uuid)::text as go_bob_score_before
  from public.games where id='aaaaaaaa-0000-0000-0000-000000000003' \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 12, 'is_winner', true)
    ))) as ed_dropw \gset
reset role;
select pg_temp.chk('edit: dropping a locked winner from the winner string -> seat_deleted',
  :'ed_dropw'::jsonb->>'ok' = 'false' and :'ed_dropw'::jsonb->>'error' = 'seat_deleted'
  and :'ed_dropw'::jsonb->>'participant_id' = :'go_alice'
  and (select winner from public.games where id='aaaaaaaa-0000-0000-0000-000000000003') = :'go_winner_before'
  and (select score from public.game_participants where id=:'go_bob'::uuid) = :'go_bob_score_before'::numeric
  and (select is_winner and deleted_at is not null from public.game_participants where id=:'go_alice'::uuid));

-- claims / suggest / link against the deleted seat
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.create_participant_claim('aaaaaaaa-0000-0000-0000-000000000003', :'go_alice') as cl_id \gset
select public.create_participant_claim('aaaaaaaa-0000-0000-0000-000000000003', 'Deleted player') as cl_name \gset
select public.link_game_participant('aaaaaaaa-0000-0000-0000-000000000003', :'go_alice',
                                   '00000000-0000-0000-0000-0000000000c1') as ln_id \gset
reset role;
select pg_temp.chk('claim: create by deleted seat id -> seat_deleted',
  :'cl_id'::jsonb->>'ok' = 'false' and :'cl_id'::jsonb->>'code' = 'seat_deleted');
select pg_temp.chk('claim: create by name Deleted player (only locked seat) -> seat_deleted',
  :'cl_name'::jsonb->>'ok' = 'false' and :'cl_name'::jsonb->>'code' = 'seat_deleted');
select pg_temp.chk('link: creator cannot attach a friend to a deleted seat',
  :'ln_id'::jsonb->>'ok' = 'false' and :'ln_id'::jsonb->>'code' = 'seat_deleted');

insert into public.participant_claims (token, game_id, name_key, participant_name, created_by, expires_at)
values ('tok-deleted-seat', 'aaaaaaaa-0000-0000-0000-000000000003', 'deleted player', 'Deleted player',
        '00000000-0000-0000-0000-0000000000b1', now() + interval '7 days');
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1','cara@example.com');
set role authenticated;
select public.claim_game_participant('tok-deleted-seat') as cl_tok \gset
select public.claim_suggested_participant(:'go_alice'::uuid) as cl_sug \gset
reset role;
select pg_temp.chk('claim: leftover token for a deleted seat -> seat_deleted',
  :'cl_tok'::jsonb->>'ok' = 'false' and :'cl_tok'::jsonb->>'code' = 'seat_deleted'
  and (select user_id is null from public.game_participants where id=:'go_alice'::uuid)
  and (select claimed_at is null from public.participant_claims where token='tok-deleted-seat'));
select pg_temp.chk('claim: claim_suggested on a deleted seat -> seat_deleted',
  :'cl_sug'::jsonb->>'ok' = 'false' and :'cl_sug'::jsonb->>'code' = 'seat_deleted');
delete from public.participant_claims where token='tok-deleted-seat';

-- living user whose name_key is 'deleted player'
insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000000d1','dan@example.com', now())
on conflict (id) do update set last_sign_in_at = excluded.last_sign_in_at;
-- Dan already exists from seed; just rename him.
update public.profiles set display_name = 'Deleted player' where id = '00000000-0000-0000-0000-0000000000d1';
insert into public.friendships (requester_id, addressee_id, status) values
 ('00000000-0000-0000-0000-0000000000b1','00000000-0000-0000-0000-0000000000d1','accepted')
on conflict do nothing;

select pg_temp.as_user('00000000-0000-0000-0000-0000000000d1','dan@example.com');
set role authenticated;
select coalesce((select count(*) from public.suggest_my_unlinked_games()
                  where participant_id = :'go_alice'::uuid), 0) as sug_n \gset
select public.claim_suggested_participant(:'go_alice'::uuid) as cl_delia \gset
reset role;
select pg_temp.chk('suggest: living "Deleted player" does not see the deleted seat', :'sug_n'::int = 0);
select pg_temp.chk('claim: living "Deleted player" cannot attach to the deleted seat',
  :'cl_delia'::jsonb->>'ok' = 'false' and :'cl_delia'::jsonb->>'code' = 'seat_deleted'
  and (select user_id is null from public.game_participants where id=:'go_alice'::uuid));

-- guest named 'Deleted player' on a new game stays fully editable and claimable
insert into public.games (id, client_game_id, created_by, game_type, winner, payload)
values ('aaaaaaaa-0000-0000-0000-0000000000a0','gh','00000000-0000-0000-0000-0000000000b1','catan','Bob',
        '{"players":[{"name":"Bob","userId":"00000000-0000-0000-0000-0000000000b1","score":5,"is_winner":true},{"name":"Deleted player","score":2,"is_winner":false}]}'::jsonb);
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('aaaaaaaa-0000-0000-0000-0000000000a0','00000000-0000-0000-0000-0000000000b1','Bob',5,true,0),
 ('aaaaaaaa-0000-0000-0000-0000000000a0',null,'Deleted player',2,false,1);
select id::text as gh_guest from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-0000000000a0' and display_name='Deleted player' and deleted_at is null \gset

select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-0000000000a0',
  jsonb_build_object('game', jsonb_build_object('winner','Pat'),
    'participants', jsonb_build_array(
      jsonb_build_object('seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 5, 'is_winner', false),
      jsonb_build_object('id', :'gh_guest'::uuid, 'seat_order', 1, 'display_name', 'Pat',
                         'score', 9, 'is_winner', true)
    ))) as ed_guest \gset
reset role;
select id::text as gh_pat from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-0000000000a0' and display_name='Pat' and deleted_at is null \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
-- restore the guest name for the claim test via another edit
select public.update_game_record('aaaaaaaa-0000-0000-0000-0000000000a0',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player'),
    'participants', jsonb_build_array(
      jsonb_build_object('seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 5, 'is_winner', false),
      jsonb_build_object('id', :'gh_pat'::uuid, 'seat_order', 1, 'display_name', 'Deleted player',
                         'score', 9, 'is_winner', true)
    ))) as ed_guest2 \gset
reset role;
select id::text as gh_guest from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-0000000000a0' and display_name='Deleted player' and deleted_at is null \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.create_participant_claim('aaaaaaaa-0000-0000-0000-0000000000a0', :'gh_guest') as cl_guest \gset
reset role;


select pg_temp.chk('guest "Deleted player": rename, score, is_winner all accepted',
  :'ed_guest'::jsonb->>'ok' = 'true'
  and exists (select 1 from jsonb_array_elements(:'ed_guest'::jsonb#>'{game,participants}') x
              where x->>'display_name' = 'Pat' and x->>'score' = '9' and (x->>'is_winner')::boolean
                and x->>'deleted_at' is null and x->>'user_id' is null));
select pg_temp.chk('guest "Deleted player": can be renamed back and claimed',
  :'ed_guest2'::jsonb->>'ok' = 'true' and (:'cl_guest'::jsonb->>'ok')::boolean
  and :'cl_guest'::jsonb->>'participant_name' = 'Deleted player'
  and exists (select 1 from public.game_participants
              where game_id='aaaaaaaa-0000-0000-0000-0000000000a0'
                and display_name='Deleted player' and score=9 and is_winner and deleted_at is null));

select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1','cara@example.com');
set role authenticated;
select public.claim_game_participant(:'cl_guest'::jsonb->>'token') as cl_guest_ok \gset
reset role;
select pg_temp.chk('guest "Deleted player": claim token links the living guest, not any locked seat',
  (:'cl_guest_ok'::jsonb->>'ok')::boolean
  and (select user_id='00000000-0000-0000-0000-0000000000c1' and deleted_at is null
       from public.game_participants where id=:'gh_guest'::uuid)
  and (select user_id is null and deleted_at is not null from public.game_participants where id=:'go_alice'::uuid));

-- guest + locked seat in the same game (GO): add a guest named Deleted player, edit them, leave locked alone
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 12, 'is_winner', true),
      jsonb_build_object('seat_order', 2, 'display_name', 'Deleted player', 'score', 1, 'is_winner', false)
    ))) as ed_addg \gset
reset role;
select id::text as go_guest from public.game_participants
 where game_id='aaaaaaaa-0000-0000-0000-000000000003' and display_name='Deleted player' and deleted_at is null \gset
select pg_temp.as_user('00000000-0000-0000-0000-0000000000b1','bob@example.com');
set role authenticated;
select public.update_game_record('aaaaaaaa-0000-0000-0000-000000000003',
  jsonb_build_object('game', jsonb_build_object('winner','Deleted player, Bob'),
    'participants', jsonb_build_array(
      jsonb_build_object('id', :'go_bob'::uuid, 'seat_order', 0, 'user_id', '00000000-0000-0000-0000-0000000000b1',
                         'display_name', 'Bob', 'score', 12, 'is_winner', true),
      jsonb_build_object('id', :'go_guest'::uuid, 'seat_order', 2, 'display_name', 'Guest D',
                         'score', 4, 'is_winner', false)
    ))) as ed_editg \gset
reset role;

select pg_temp.chk('same game: guest "Deleted player" is added and later renamed; locked seat untouched',
  :'ed_addg'::jsonb->>'ok' = 'true' and :'ed_editg'::jsonb->>'ok' = 'true'
  and exists (select 1 from public.game_participants
              where game_id='aaaaaaaa-0000-0000-0000-000000000003'
                and display_name='Guest D' and score=4 and deleted_at is null and user_id is null)
  and (select display_name='Deleted player' and user_id is null and deleted_at is not null
        and score=:'go_alice_score'::numeric
       from public.game_participants where id=:'go_alice'::uuid)
  and (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000003') = 3);

-- ------------------------------------------------------------------ Eve: deleted straight from auth.users, no RPC (dashboard / admin API)
select count(*) as games_e from public.games \gset
select count(*) as bob_rows_e from public.game_participants where user_id = '00000000-0000-0000-0000-0000000000b1' \gset
delete from auth.users where id = '00000000-0000-0000-0000-0000000000f1';
select pg_temp.chk('direct auth delete (Eve): no cascade wipe of games', (select count(*) from public.games) = :games_e);
select pg_temp.chk('direct auth delete (Eve): GE kept, 2 participants, Eve seat anonymized by trigger',
  (select count(*) from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000006') = 2
  and exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000006' and seat_order=0 and user_id is null and display_name='Deleted player' and deleted_at is not null)
  and (select created_by is null and winner = 'Deleted player' and position('00000000-0000-0000-0000-0000000000f1' in payload::text) = 0
       from public.games where id='aaaaaaaa-0000-0000-0000-000000000006'));
select pg_temp.chk('direct auth delete (Eve): Bob''s rows unchanged', (select count(*) from public.game_participants where user_id='00000000-0000-0000-0000-0000000000b1') = :bob_rows_e);
select pg_temp.chk('direct auth delete (Eve): Eve Club transferred to Cara',
  (select created_by from public.groups where id='99999999-0000-0000-0000-000000000004') = '00000000-0000-0000-0000-0000000000c1'
  and exists (select 1 from public.group_members where group_id='99999999-0000-0000-0000-000000000004' and user_id='00000000-0000-0000-0000-0000000000c1' and role='owner'));
select pg_temp.chk('direct auth delete (Eve): Eve-Bob friendship gone', not exists (select 1 from public.friendships where requester_id='00000000-0000-0000-0000-0000000000f1'));

-- FK-level proof (trigger disabled): even without the anonymizer, deleting a creator only nulls created_by
alter table public.profiles disable trigger trg_v29_profiles_anonymize;
select count(*) as games_c from public.games \gset
delete from auth.users where id = '00000000-0000-0000-0000-0000000000c1';
select pg_temp.chk('FK only (Cara, trigger off): no games lost', (select count(*) from public.games) = :games_c);
select pg_temp.chk('FK only (Cara, trigger off): Cara Crew group survives with created_by null',
  exists (select 1 from public.groups where id='99999999-0000-0000-0000-000000000003' and created_by is null));
alter table public.profiles enable trigger trg_v29_profiles_anonymize;

-- admin still intact at the end
select pg_temp.chk('end: admin profile and Bob intact',
  exists (select 1 from public.profiles where id='00000000-0000-0000-0000-0000000000e1')
  and exists (select 1 from public.profiles where id='00000000-0000-0000-0000-0000000000b1'));
