create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'::jsonb, created_at timestamptz default now(), last_sign_in_at timestamptz);
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create or replace function auth.role() returns text language sql stable as $$ select coalesce(current_setting('request.jwt.claim.role', true), 'anon') $$;
grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;
grant select on auth.users to authenticated;

-- Mirror Supabase: pgcrypto lives in schema extensions, not public.
-- Migrations may still run "create extension if not exists pgcrypto;" which is a
-- no-op once it exists here. Functions with search_path=public must call
-- extensions.gen_random_bytes (see supabase_v29_pgcrypto_search_path.sql).
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;

