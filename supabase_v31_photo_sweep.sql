-- =============================================================================
-- TallyIt v31 - game-photos sweep helpers (for the sweep-game-photos Edge Function)
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once (create or replace + revoke/grant only; no tables, no data changes).
-- Run AFTER supabase_v30_game_notes.sql (needs public.game_notes, public.game_photo_trash and the
-- private 'game-photos' bucket) and supabase_v30_1_feed_own_posts.sql (live order).
-- Built 2026-12-04 (Rand approved building the cleanup job, relayed by Manager). Ships after v36 UI.
--
-- Adds four RPCs, all SECURITY DEFINER, search_path=public, EXECUTE revoked from public, anon and
-- authenticated and granted ONLY to service_role (the Edge Function's admin client):
--   sweep_photos_list_trash(p_limit int default 100, p_after text default null)
--     -> {ok, items:[{path, referenced, in_storage, bytes}]}   read-only, keyset page by path > p_after
--   sweep_photos_list_orphans(p_limit int default 100, p_after text default null, p_grace_seconds int default 604800)
--     -> {ok, grace_seconds, items:[{path, bytes, created_at}]}   read-only. game-photos objects whose
--        created_at is older than the grace (never less than 7 days: smaller values are raised to 604800),
--        that NO game_notes.photo_path / thumb_path references and that are NOT queued in game_photo_trash
--        (queued paths belong to the trash pass, so dry-run counts do not double up).
--   sweep_photos_referenced(p_paths text[]) -> {ok, referenced:[path...]}   the subset of p_paths that a
--        game_notes row references right now (the function re-checks this just before each Storage delete).
--   sweep_photos_forget_trash(p_paths text[]) -> {ok, deleted}   deletes game_photo_trash rows whose path is
--        in p_paths (qualified WHERE; passes pg-safeupdate). Called only after the Storage delete of those
--        paths succeeded or reported them missing, or to drop a queued path that is referenced again.
-- Bytes come from storage.objects.metadata->>'size' (null when absent or not numeric).
--
-- Rollback: supabase_v31_photo_sweep_rollback.sql (drops the four functions; nothing else to undo, no data
--   is touched by this file). Undeploy the Edge Function and unschedule the cron job first
--   (docs/briefs/v31-photo-sweep.md). Objects the sweep already removed from Storage cannot be restored.
-- Optional schedule: supabase_v31_photo_sweep_cron.sql (separate file, needs Rand's own words at ship time).
-- =============================================================================

create or replace function public.sweep_photos_list_trash(p_limit int default 100, p_after text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lim int := least(greatest(coalesce(p_limit, 100), 1), 1000);
begin
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(jsonb_build_object(
             'path', t.path,
             'referenced', exists (select 1 from public.game_notes n where n.photo_path = t.path)
                        or exists (select 1 from public.game_notes n where n.thumb_path = t.path),
             'in_storage', o.name is not null,
             'bytes', case when o.metadata->>'size' ~ '^[0-9]{1,15}$' then (o.metadata->>'size')::bigint end)
           order by t.path)
      from (select tr.path from public.game_photo_trash tr
             where p_after is null or tr.path > p_after
             order by tr.path limit v_lim) t
      left join storage.objects o on o.bucket_id = 'game-photos' and o.name = t.path), '[]'::jsonb));
end;
$$;

create or replace function public.sweep_photos_list_orphans(p_limit int default 100, p_after text default null,
                                                           p_grace_seconds int default 604800)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lim   int := least(greatest(coalesce(p_limit, 100), 1), 1000);
  v_grace int := greatest(coalesce(p_grace_seconds, 604800), 604800);   -- never less than 7 days
begin
  return jsonb_build_object('ok', true, 'grace_seconds', v_grace, 'items', coalesce((
    select jsonb_agg(jsonb_build_object('path', q.name, 'bytes', q.bytes, 'created_at', q.created_at) order by q.name)
      from (select o.name, o.created_at,
                   case when o.metadata->>'size' ~ '^[0-9]{1,15}$' then (o.metadata->>'size')::bigint end bytes
              from storage.objects o
             where o.bucket_id = 'game-photos'
               and o.created_at < now() - make_interval(secs => v_grace)
               and (p_after is null or o.name > p_after)
               and not exists (select 1 from public.game_notes n where n.photo_path = o.name)
               and not exists (select 1 from public.game_notes n where n.thumb_path = o.name)
               and not exists (select 1 from public.game_photo_trash t where t.path = o.name)
             order by o.name limit v_lim) q), '[]'::jsonb));
end;
$$;

create or replace function public.sweep_photos_referenced(p_paths text[])
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('ok', true, 'referenced', coalesce((
    select jsonb_agg(distinct p.path order by p.path)
      from unnest(coalesce(p_paths, '{}'::text[])) as p(path)
     where exists (select 1 from public.game_notes n where n.photo_path = p.path)
        or exists (select 1 from public.game_notes n where n.thumb_path = p.path)), '[]'::jsonb))
$$;

create or replace function public.sweep_photos_forget_trash(p_paths text[])
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n int := 0;
begin
  if p_paths is null or cardinality(p_paths) = 0 then
    return jsonb_build_object('ok', true, 'deleted', 0);
  end if;
  delete from public.game_photo_trash where path = any (p_paths);
  get diagnostics v_n = row_count;
  return jsonb_build_object('ok', true, 'deleted', v_n);
end;
$$;

revoke all on function public.sweep_photos_list_trash(int, text) from public, anon, authenticated;
revoke all on function public.sweep_photos_list_orphans(int, text, int) from public, anon, authenticated;
revoke all on function public.sweep_photos_referenced(text[]) from public, anon, authenticated;
revoke all on function public.sweep_photos_forget_trash(text[]) from public, anon, authenticated;
grant execute on function public.sweep_photos_list_trash(int, text) to service_role;
grant execute on function public.sweep_photos_list_orphans(int, text, int) to service_role;
grant execute on function public.sweep_photos_referenced(text[]) to service_role;
grant execute on function public.sweep_photos_forget_trash(text[]) to service_role;
