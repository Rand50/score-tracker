\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- v29.1 scenarios. Run as a login role whose session_preload_libraries loads pg-safeupdate
-- (the harness mimics PostgREST's authenticator). Each check prints PASS: / FAIL:.
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;
create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin execute p_sql; return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']'; end $$;

-- safeupdate really is loaded in this session
create table public._sa_probe (a int);
select pg_temp.expect_err('harness: safeupdate rejects unqualified DELETE (21000)', 'delete from public._sa_probe', '21000');
select pg_temp.expect_err('harness: safeupdate rejects unqualified UPDATE (21000)', 'update public._sa_probe set a = 1', '21000');
select pg_temp.expect_err('harness: safeupdate rejects unqualified DELETE inside a DO block (21000)', 'do $x$ begin delete from public._sa_probe; end $x$', '21000');
delete from public._sa_probe where true;
update public._sa_probe set a = 1 where true;
select pg_temp.chk('harness: where true passes safeupdate (DELETE and UPDATE)', true);
drop table public._sa_probe;

insert into auth.users (id, email, last_sign_in_at) values
 ('00000000-0000-0000-0000-0000000000a1','alice@example.com', now()),
 ('00000000-0000-0000-0000-0000000000b1','bob@example.com', now());
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-0000000000a1','Alice A','alice@example.com','ALIC-0001'),
 ('00000000-0000-0000-0000-0000000000b1','Bob B','bob@example.com','BOBB-0002')
on conflict (id) do update set display_name = excluded.display_name;
insert into public.games (id, client_game_id, created_by, game_type, target, winner, payload) values
 ('aaaaaaaa-0000-0000-0000-000000000001','solo','00000000-0000-0000-0000-0000000000a1','catan',10,'Alice',
  '{"rounds":[],"players":[{"name":"Alice","score":10,"userId":"00000000-0000-0000-0000-0000000000a1"},{"name":"Gus","score":3}]}'),
 ('aaaaaaaa-0000-0000-0000-000000000002','shared','00000000-0000-0000-0000-0000000000a1','catan',10,'Alice',
  '{"rounds":[],"players":[{"name":"Alice","score":10,"userId":"00000000-0000-0000-0000-0000000000a1"},{"name":"Bob","score":8,"userId":"00000000-0000-0000-0000-0000000000b1"}]}');
insert into public.game_participants (game_id, user_id, display_name, score, is_winner, seat_order) values
 ('aaaaaaaa-0000-0000-0000-000000000001','00000000-0000-0000-0000-0000000000a1','Alice',10,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000001',null,'Gus',3,false,1),
 ('aaaaaaaa-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000a1','Alice',10,true,0),
 ('aaaaaaaa-0000-0000-0000-000000000002','00000000-0000-0000-0000-0000000000b1','Bob',8,false,1);

-- the throwaway flow: authenticated user calls delete_my_account_prepare (as PostgREST does)
select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false);
select set_config('request.jwt.claims', jsonb_build_object('sub','00000000-0000-0000-0000-0000000000a1','role','authenticated','email','alice@example.com','iat',extract(epoch from now())::bigint)::text, false);
set role authenticated;
select pg_temp.chk('prepare under safeupdate: ok=true', (select (r->>'ok')::boolean from (select public.delete_my_account_prepare('DELETE') r) q));
reset role;
select pg_temp.chk('solo game deleted', not exists (select 1 from public.games where id='aaaaaaaa-0000-0000-0000-000000000001'));
select pg_temp.chk('shared game kept, created_by null', exists (select 1 from public.games where id='aaaaaaaa-0000-0000-0000-000000000002' and created_by is null));
select pg_temp.chk('shared game seat is Deleted player with deleted_at', exists (select 1 from public.game_participants where game_id='aaaaaaaa-0000-0000-0000-000000000002' and user_id is null and display_name='Deleted player' and deleted_at is not null));
-- function shape unchanged
select pg_temp.chk('_v29_anonymize_user: security definer, search_path=public',
  (select prosecdef and proconfig = array['search_path=public'] from pg_proc where oid = 'public._v29_anonymize_user(uuid)'::regprocedure));
select pg_temp.chk('_v29_anonymize_user: not executable by anon/authenticated/public',
  not has_function_privilege('anon','public._v29_anonymize_user(uuid)','execute')
  and not has_function_privilege('authenticated','public._v29_anonymize_user(uuid)','execute'));
select pg_temp.chk('_v29_anonymize_user: body has the where true delete',
  pg_get_functiondef('public._v29_anonymize_user(uuid)'::regprocedure) ~ 'delete from _v29_games where true;');
