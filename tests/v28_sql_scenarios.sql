\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
-- =============================================================================
-- v28 pgcrypto search_path scenarios. Prereq: stub (pgcrypto in extensions) +
-- social..v27 + v28 applied three times (see tests/run_v28_sql.sh).
-- Each check prints "PASS: ..." or "FAIL: ...".
-- =============================================================================
create or replace function pg_temp.chk(p_name text, p_ok boolean) returns text language sql as $$
  select case when coalesce(p_ok, false) then 'PASS: ' else 'FAIL: ' end || p_name $$;

create or replace function pg_temp.as_user(p uuid, p_email text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p::text, ''), false);
  perform set_config('request.jwt.claims',
    case when p is null then '{}'
    else json_build_object('sub', p, 'email', p_email, 'role', 'authenticated')::text
    end, false);
end $$;

create or replace function pg_temp.expect_err(p_name text, p_sql text, p_code text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'FAIL: ' || p_name || ' (no error raised)';
exception when others then
  return case when sqlstate = p_code then 'PASS: ' else 'FAIL: ' end || p_name || ' [' || sqlstate || ']';
end $$;

-- ------------------------------------------------------------------ extension + function shape
select pg_temp.chk('pgcrypto lives in schema extensions, not public',
  (select n.nspname from pg_extension e join pg_namespace n on n.oid = e.extnamespace
    where e.extname = 'pgcrypto') = 'extensions'
  and not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.proname = 'gen_random_bytes' and n.nspname = 'public'));

select pg_temp.chk('create_participant_claim uses extensions.gen_random_bytes, search_path=public',
  (select prosecdef and proconfig::text like '%search_path=public%'
      and pg_get_functiondef(oid) like '%extensions.gen_random_bytes(%'
      and pg_get_functiondef(oid) not like '%encode(gen_random_bytes(%'
     from pg_proc
    where proname = 'create_participant_claim' and pronamespace = 'public'::regnamespace));

select pg_temp.chk('create_participant_claim grants: authenticated=EXECUTE, anon=no',
  (select has_function_privilege('authenticated', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute')
     from pg_proc p
    where p.proname = 'create_participant_claim' and p.pronamespace = 'public'::regnamespace));

-- No leftover unqualified pgcrypto calls in public functions that pin search_path=public.
-- gen_random_uuid is core and allowed. Look for gen_random_bytes / gen_salt / crypt / hmac / digest(.
select pg_temp.chk('no other public search_path=public functions call unqualified pgcrypto',
  not exists (
    select 1 from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proconfig::text like '%search_path=public%'
      and (
        (pg_get_functiondef(p.oid) ~ 'gen_random_bytes\(' and pg_get_functiondef(p.oid) !~ 'extensions\.gen_random_bytes\(')
        or (pg_get_functiondef(p.oid) ~ 'gen_salt\(' and pg_get_functiondef(p.oid) !~ 'extensions\.gen_salt\(')
        or (pg_get_functiondef(p.oid) ~ '[^a-z_]crypt\(' and pg_get_functiondef(p.oid) !~ 'extensions\.crypt\(')
        or (pg_get_functiondef(p.oid) ~ 'hmac\(' and pg_get_functiondef(p.oid) !~ 'extensions\.hmac\(')
        or (pg_get_functiondef(p.oid) ~ 'digest\(' and pg_get_functiondef(p.oid) !~ 'extensions\.digest\(')
      )
  ));

select pg_temp.chk('gen_random_uuid is available without pgcrypto-on-public (core)',
  gen_random_uuid() is not null);

select pg_temp.chk('extensions.gen_random_bytes is callable from public search_path',
  (select length(encode(extensions.gen_random_bytes(18), 'base64')) > 0));

-- ------------------------------------------------------------------ runtime: claim works
insert into auth.users (id, email) values
 ('00000000-0000-0000-0000-00000000000a','rand@example.com'),
 ('00000000-0000-0000-0000-00000000000b','audrey@example.com');
insert into public.profiles (id, display_name, email, friend_code) values
 ('00000000-0000-0000-0000-00000000000a','Rand','rand@example.com','RAND-0001'),
 ('00000000-0000-0000-0000-00000000000b','Audrey','audrey@example.com','AUDR-0002')
on conflict (id) do update set display_name = excluded.display_name, email = excluded.email;
insert into public.games (id, client_game_id, created_by, game_type, payload) values
 ('11111111-1111-1111-1111-111111111111','g_1','00000000-0000-0000-0000-00000000000a','catan',
  '{"players":[{"name":"Rand","score":10},{"name":"Zach H","score":6}]}');
insert into public.game_participants (game_id, user_id, display_name, score, seat_order) values
 ('11111111-1111-1111-1111-111111111111','00000000-0000-0000-0000-00000000000a','Rand',10,0),
 ('11111111-1111-1111-1111-111111111111',null,'Zach H',6,1);

select pg_temp.as_user('00000000-0000-0000-0000-00000000000a', 'rand@example.com');
set role authenticated;

select pg_temp.chk('creator claim for guest returns ok, token, url',
  (select (r->>'ok')::boolean
      and length(r->>'token') > 8
      and (r->>'url') = 'https://tallyit.fun/?claim=' || (r->>'token')
      and r->>'participant_name' = 'Zach H'
     from (select public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'Zach H') r) s));

select pg_temp.chk('claim token stored for reshare test',
  length(set_config('test.claim',
    public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'zach h')->>'token', false)) > 8);

select pg_temp.chk('reshare reuses the same open token',
  public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'Zach H')->>'token'
  = current_setting('test.claim'));

select pg_temp.chk('preview of the new token is open',
  public.preview_participant_claim(current_setting('test.claim'))->>'status' = 'open');

reset role;
select pg_temp.as_user(null, null);
set role anon;
select pg_temp.expect_err('anon cannot execute create_participant_claim',
  $q$select public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'Zach H')$q$,
  '42501');
reset role;

select pg_temp.as_user('00000000-0000-0000-0000-00000000000b', 'audrey@example.com');
set role authenticated;
select pg_temp.chk('non-creator cannot create a claim',
  public.create_participant_claim('11111111-1111-1111-1111-111111111111', 'Zach H')->>'code' = 'forbidden');
reset role;

select pg_temp.chk('exactly one open claim row was written',
  (select count(*) from public.participant_claims
    where game_id = '11111111-1111-1111-1111-111111111111' and claimed_at is null) = 1);
