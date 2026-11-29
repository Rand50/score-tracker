\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- Run AFTER social..v28 and BEFORE v28, with pgcrypto installed in schema
-- extensions (tests/supabase_auth_stub.sql). Expect create_participant_claim
-- to fail with "function gen_random_bytes(integer) does not exist".
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;

select pg_temp.chk('pgcrypto lives in schema extensions, not public',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgcrypto') = 'extensions');

select pg_temp.chk('gen_random_bytes is not in public',
  not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.proname = 'gen_random_bytes' and n.nspname = 'public'));

select pg_temp.chk('pre-v28 body has unqualified gen_random_bytes',
  pg_get_functiondef('public.create_participant_claim(uuid,text)'::regprocedure) like '%encode(gen_random_bytes(%'
  and pg_get_functiondef('public.create_participant_claim(uuid,text)'::regprocedure) not like '%extensions.gen_random_bytes(%');

insert into auth.users (id, email) values
 ('00000000-0000-0000-0000-00000000000a','rand@example.com');
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-00000000000a','Rand','rand@example.com','RAND-0001')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email;
insert into public.games (id, client_game_id, created_by, game_type, payload) values
 ('11111111-1111-1111-1111-111111111111','g_pre','00000000-0000-0000-0000-00000000000a','catan',
  '{"players":[{"name":"Rand","score":10},{"name":"Zach H","score":6}]}');
insert into public.game_participants (game_id, user_id, display_name, score, seat_order) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','Rand',10,0),
 ('11111111-1111-1111-1111-111111111111',null,'Zach H',6,1);

create or replace function pg_temp.as_user(p uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims',
    case when p is null then '{}'
    else json_build_object('sub', p, 'email', 'rand@example.com', 'role', 'authenticated')::text
    end, false);
end $$;

create or replace function pg_temp.claim_error() returns text language plpgsql as $$
declare
  v_res jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-00000000000a');
  begin
    set role authenticated;
    v_res := public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'Zach H');
    reset role;
    return 'FAIL: pre-v28 claim unexpectedly succeeded: ' || coalesce(v_res::text, 'null');
  exception when others then
    reset role;
    if sqlerrm ilike '%gen_random_bytes%does not exist%' then
      return 'PASS: pre-v28 claim fails with gen_random_bytes does not exist';
    end if;
    return 'FAIL: pre-v28 claim unexpected error [' || sqlstate || '] ' || sqlerrm;
  end;
end $$;

select pg_temp.claim_error();
