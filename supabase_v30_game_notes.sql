-- =============================================================================
-- TallyIt v30 - Game log note + one photo (private Storage, signed URLs)
-- Target Supabase project: lezfdnqqfejqyxqwlcfg
-- Safe to run more than once. Run AFTER supabase_v29_account_deletion.sql
-- (needs social..v28 and v29: game_participants.deleted_at, delete_my_account_prepare,
-- _v29_anonymize_user, _v29_profiles_before_delete).
--
-- POSTING (UI 2026-12-01, supersedes the friend rule below): friends of players see a game's note,
--   photo and summary ONLY while the recorder has it posted (games.is_posted, default false; set at
--   log time on INSERT or later with set_game_posted). Players always see their games' notes.
--   Audience (Rand 2026-12-01): "Friends of everyone who played" (_v30_post_audience). posted_at is
--   set when posted, null when unposted. Recorder account deletion unposts their games (_v30_clear_user_notes).
--
-- Rand's decision (2026-12-01, relayed by Manager): "Players and their friends can see it".
--   VIEW (read-only): the recorder (games.created_by), every player seat with an account
--   (game_participants.user_id not null AND deleted_at is null), and the ACCEPTED friends
--   (public.friendships.status = 'accepted', either direction) of any of those players.
--   Pending/declined friends, group members who are not players, deleted seats and everyone
--   else are denied. EDIT / UPLOAD / DELETE: the recorder only.
--   Note: Backend had advised option B (same audience as can_view_game); option C was chosen.
--
-- Adds
--   public.game_notes (game_id pk -> games on delete cascade, author_id, note <= 500 chars (Rand 2026-12-01; was 1000),
--     photo_path '{game_id}/{uuid}.webp|jpg' inside the game's own folder, updated_at).
--     RLS on; SELECT only for _v30_can_view_game_note(); no client INSERT/UPDATE/DELETE.
--   public.game_photo_trash (path pk, owner_id, reason, queued_at): queue of Storage objects
--     to remove (photo replaced/removed, note or game deleted, account deleted). No client access;
--     service_role (Edge Functions) reads and deletes rows after removing the objects.
--   Storage bucket 'game-photos' (private, 1 MB, image/webp + image/jpeg) and storage.objects
--     policies: SELECT (needed for createSignedUrl) = note viewers; INSERT/DELETE = recorder;
--     no UPDATE (objects are immutable; a replacement uses a new uuid).
--   Helpers: _v30_path_game(text), _v30_photo_name_ok(text), _v30_object_meta_ok(text, jsonb) (G1), _v30_is_game_recorder(uuid, uuid),
--     _v30_can_view_game_note(uuid, uuid), _v30_clear_user_notes(uuid) (internal).
--   RPCs (authenticated only):
--     get_game_note(p_game_id uuid) -> {ok, game_id, note, photo_path, updated_at, can_edit}
--       | {ok:false, error:'not_signed_in'|'not_found'}   (not_found also for "not allowed")
--     get_game_note also returns thumb_path, recorder_id, recorder_name.
--     update_game_note(p_game_id uuid, p_note text, p_photo_path text,
--                      p_expected_updated_at timestamptz default null, p_thumb_path text default null)
--       recorder only; sets ALL fields (null/blank = cleared; note + photo cleared = row removed).
--       thumb_path: ~176px .webp or .jpg (v30 G1) in the same game folder, a different uuid from the
--       photo, needs a photo, must be uploaded first. A newly referenced photo/thumb must have Storage
--       metadata matching its extension (.webp = image/webp, .jpg = image/jpeg) and size <= 1 MB.
--       -> {ok:true, game_id, note, photo_path, thumb_path, updated_at, can_edit:true, old_photo_path, old_thumb_path}
--       | {ok:false, error:'not_signed_in'|'not_found'|'forbidden'|'conflict'|'photo_not_uploaded'
--                  |'invalid_input', reason:'note_too_long'|'photo_path'|'thumb_path', message}
--       The photo must already be uploaded (upload first, then write the reference).
--   has_note(games), has_photo(games): PostgREST computed fields for History rows (select=...,has_note,has_photo);
--     true only when the caller may view the note.
--   list_feed_games(p_before_posted_at, p_before_id, p_limit default 20, max 50) -> {ok, games[], next_cursor}:
--     Friends Feed (section 11). Indexes idx_games_feed_recorder, idx_game_participants_feed;
--     game_participants.game_posted_at = trigger-kept copy of games.posted_at (seat-side feed key).
--   v29 hooks (redefined, same signatures): delete_my_account_prepare now clears the user's notes
--     and photos first and returns photo_paths[] (all queued trash paths for that user, so a retry
--     returns them again until the Edge Function removes them); _v29_profiles_before_delete
--     clears notes first too (dashboard / auth.admin deletes).
--   export_my_data() (v29 signature/grants) now adds games[].note = {note, photo_path, updated_at,
--     is_author} | null for games the user recorded or played in; no signed URLs.
--
-- DRY-RUN PLAN (Release & QA only; Backend never applies this):
--   0. Credentials from the environment only; never print or paste tokens.
--   1. Confirm v29 is applied (select to_regprocedure('public._v29_anonymize_user(uuid)') is not null)
--      and v29.1 too (pg_get_functiondef of _v29_anonymize_user contains 'delete from _v29_games where true').
--      Before counts: games, game_participants, friendships, storage.buckets, storage.objects;
--      select policyname from pg_policies where schemaname='storage' and tablename='objects';
--   2. BEGIN; \i supabase_v30_game_notes.sql; check: game_notes + game_photo_trash exist with
--      relrowsecurity = true; bucket 'game-photos' public = false; 3 game_photos_* policies;
--      has_function_privilege('anon','public.update_game_note(uuid,text,text,timestamptz,text)','execute') = false;
--      has_function_privilege('authenticated','public._v30_clear_user_notes(uuid)','execute') = false;
--      step-1 counts unchanged except storage.buckets +1; ROLLBACK; confirm back to step 1.
--   3. Apply in a transaction; COMMIT only if step 2 passes inside it. Apply once more (idempotent).
--   4. Smoke as anon: rpc get_game_note -> 42501. As the admin JWT on one of Rand's own games:
--      get_game_note -> ok, note null. Do not write notes on other people's games.
--   5. Deploy the updated delete-account Edge Function AFTER this file (it reads photo_paths;
--      older SQL simply returns none, so either order is safe).
--
-- ROLLBACK NOTES:
--   - Safe before any photo exists: drop policy game_photos_select_viewers / game_photos_insert_recorder /
--     game_photos_delete_recorder on storage.objects; drop function public.get_game_note(uuid),
--     public.update_game_note(uuid,text,text,timestamptz,text), public.has_note(public.games),
--     public.has_photo(public.games), public._v30_*; drop table public.game_notes,
--     public.game_photo_trash; delete the empty bucket via the Storage API or dashboard.
--   - Re-apply supabase_v29_account_deletion.sql afterward to restore the v29 bodies of
--     delete_my_account_prepare, _v29_profiles_before_delete and export_my_data, THEN re-apply
--     supabase_v29_1_safeupdate_fix.sql (the v29 file alone brings back the unqualified
--     `delete from _v29_games;` that fails with 21000 under safeupdate); re-apply
--     supabase_v26_favorites_game_edit.sql's get_game_detail only if v30 is fully dropped.
--   - games.is_posted: drop trigger trg_v30_games_guard_posted, drop function set_game_posted(uuid,boolean),
--     _v30_games_guard_posted(); dropping the column loses who posted what (needs Rand's approval).
--   - Friends Feed (section 11), safe at any time (read-only, no data): drop function
--     public.list_feed_games(timestamptz,uuid,int), public._v30_feed_item(uuid,uuid), public._v30_note_excerpt(text);
--     drop trigger trg_v30_seat_posted_at on public.game_participants, trg_v30_games_sync_seat_posted on public.games;
--     drop function public._v30_seat_posted_at(), public._v30_games_sync_seat_posted();
--     drop index if exists public.idx_games_feed_recorder, public.idx_game_participants_feed;
--     alter table public.game_participants drop column if exists game_posted_at (derived copy, no data lost).
--     The client's listFeedGames then gets a missing-function error and shows the feed as unavailable.
--   - Note cap (500): to go back to 1000, alter table public.game_notes drop constraint game_notes_note_len,
--     add it with "between 1 and 1000", and restore 1000 in update_game_note's check (widening never fails).
--     Lowering it again fails while any note is longer than the new cap.
--   - G1 .jpg thumbnails (2026-12-02): to go back to webp-only, first check
--     select count(*) from public.game_notes where thumb_path like '%.jpg' (must be 0, or null those
--     thumb_path values: the trigger queues them in game_photo_trash), then drop and re-add
--     game_notes_thumb_in_folder with '\.webp$' and restore "v_thumb !~ '\.webp$'" in update_game_note.
--     _v30_object_meta_ok can stay (it only narrows); to remove it, re-create update_game_note without
--     the two metadata checks first, then drop function public._v30_object_meta_ok(text, jsonb).
--   - Once notes or photos exist, dropping game_notes destroys them and leaves orphan objects:
--     remove the objects first (Storage API, service role), then drop. Needs Rand's approval.
-- =============================================================================

grant usage on schema public to anon, authenticated;

-- -----------------------------------------------------------------------------
-- 1. Tables
-- -----------------------------------------------------------------------------
create table if not exists public.game_notes (
  game_id    uuid primary key references public.games(id) on delete cascade,
  author_id  uuid references public.profiles(id) on delete cascade,
  note       text,
  photo_path text,
  thumb_path text,                -- ~176px webp or jpg beside the full photo, same game folder
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint game_notes_note_len check (note is null or char_length(note) between 1 and 500),
  constraint game_notes_photo_in_folder check (
    photo_path is null
    or photo_path ~ ('^' || game_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')),
  constraint game_notes_not_empty check (note is not null or photo_path is not null)
);
create index if not exists idx_game_notes_author on public.game_notes (author_id);

-- Note cap 500 characters (Rand 2026-12-01, replaces 1000). char_length counts Unicode code points
-- (not bytes, not UTF-16 units): 'é' = 1, a single emoji = 1, a ZWJ family emoji = several.
-- Re-apply: if an existing game_notes_note_len is not the 500 version (e.g. an older 1000 draft),
-- drop it and add the 500 one; a no-op once it is current. If any row has more than 500 characters
-- the ADD fails (23514) and the whole apply rolls back: shorten or export those notes first.
do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_note_len';
  if v_def is null or v_def not like '%500)%' or v_def like '%1000%' then
    alter table public.game_notes drop constraint if exists game_notes_note_len;
    alter table public.game_notes add constraint game_notes_note_len
      check (note is null or char_length(note) between 1 and 500);
  end if;
end $$;

-- thumb_path (added after the 47bc911 draft; guarded so older local drafts upgrade cleanly)
alter table public.game_notes add column if not exists thumb_path text;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder') then
    alter table public.game_notes add constraint game_notes_thumb_in_folder check (
      thumb_path is null
      or (photo_path is not null and thumb_path <> photo_path
          and thumb_path ~ ('^' || game_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')));
  end if;
end $$;

-- v30 G1 (2026-12-02, iPhone): thumbnails may be .jpg as well as .webp (iOS Safari may not encode
-- WebP from a canvas). Re-apply: an older webp-only game_notes_thumb_in_folder is dropped and
-- re-added with (webp|jpg); a no-op once it is current. Widening never fails on existing rows.
do $$
declare v_def text;
begin
  select pg_get_constraintdef(oid) into v_def from pg_constraint
   where conrelid = 'public.game_notes'::regclass and conname = 'game_notes_thumb_in_folder';
  if v_def is null or v_def not like '%(webp|jpg)$%' then
    alter table public.game_notes drop constraint if exists game_notes_thumb_in_folder;
    alter table public.game_notes add constraint game_notes_thumb_in_folder check (
      thumb_path is null
      or (photo_path is not null and thumb_path <> photo_path
          and thumb_path ~ ('^' || game_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$')));
  end if;
end $$;

-- is_posted (UI 2026-12-01 "Log" vs "Log and post"): the recorder posts a game to the players'
-- accepted friends. Default false. Settable on INSERT (games_insert_creator RLS = recorder only);
-- after that only set_game_posted can change it (guard below ignores direct UPDATEs, so a re-save
-- upsert can never silently unpost or post a game).
alter table public.games add column if not exists is_posted boolean not null default false;
-- posted_at: when it was (last) posted; null while unposted. Server-set only.
alter table public.games add column if not exists posted_at timestamptz;
do $$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.games'::regclass and conname = 'games_posted_at_matches') then
    alter table public.games add constraint games_posted_at_matches check (is_posted = (posted_at is not null));
  end if;
end $$;
create index if not exists idx_games_posted_ended on public.games (ended_at desc, id desc) where is_posted;

create or replace function public._v30_games_guard_posted()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'INSERT' then
    new.is_posted := coalesce(new.is_posted, false);
    new.posted_at := case when new.is_posted then now() end;          -- client cannot pick posted_at
  elsif coalesce(current_setting('tallyit.v30_post', true), '') <> 'on' then
    new.is_posted := old.is_posted;                                    -- re-save upsert, update_game_record,
    new.posted_at := old.posted_at;                                    -- direct UPDATE: flag never changes
  end if;
  return new;
end;
$$;
drop trigger if exists trg_v30_games_guard_posted on public.games;
create trigger trg_v30_games_guard_posted
  before insert or update on public.games
  for each row execute function public._v30_games_guard_posted();

create table if not exists public.game_photo_trash (
  path      text primary key,
  owner_id  uuid,                 -- no FK: must survive the owner's profile delete
  reason    text not null,
  queued_at timestamptz not null default now()
);
create index if not exists idx_game_photo_trash_owner on public.game_photo_trash (owner_id);

alter table public.game_notes enable row level security;
alter table public.game_photo_trash enable row level security;
revoke all on public.game_notes from public, anon, authenticated;
revoke all on public.game_photo_trash from public, anon, authenticated;
grant select on public.game_notes to authenticated;
grant select, delete on public.game_photo_trash to service_role;
grant select on public.game_notes to service_role;

-- -----------------------------------------------------------------------------
-- 2. Helpers
-- -----------------------------------------------------------------------------
create or replace function public._v30_path_game(p_name text)
returns uuid
language sql
immutable
set search_path = public
as $$
  select case when p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
              then split_part(p_name, '/', 1)::uuid end
$$;

create or replace function public._v30_photo_name_ok(p_name text)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$', false)
$$;

-- v30 G1: an uploaded object's Storage metadata must match its name: .webp = image/webp,
-- .jpg = image/jpeg, size <= 1048576 bytes (the bucket cap). Keys that are absent are not
-- checked (the bucket's allowed_mime_types and file_size_limit already enforce both on upload);
-- this is a second check at the moment the note starts to reference the object.
create or replace function public._v30_object_meta_ok(p_name text, p_meta jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
  select coalesce(
    (p_meta is null or p_meta->>'mimetype' is null
       or (p_name ~ '\.webp$' and p_meta->>'mimetype' = 'image/webp')
       or (p_name ~ '\.jpg$'  and p_meta->>'mimetype' = 'image/jpeg'))
    and (p_meta is null or coalesce(p_meta->>'size', '') !~ '^[0-9]+$' or (p_meta->>'size')::bigint <= 1048576),
    false)
$$;

-- A signed-in caller may only ask about themselves (no probing other people's access).
create or replace function public._v30_is_game_recorder(p_game_id uuid, p_uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null and p_game_id is not null
     and (auth.uid() is null or auth.uid() = p_uid)
     and exists (select 1 from public.games g where g.id = p_game_id and g.created_by = p_uid)
$$;

-- Players = recorder + account seats that are not deleted (game_participants.deleted_at is null).
-- Links/claims (v24) set game_participants.user_id on the SAME games row, so a linked or claimed
-- player is a player of the original game and reads its is_posted; there are no copies.
create or replace function public._v30_game_players(p_game_id uuid)
returns table (pid uuid)
language sql
stable
security definer
set search_path = public
as $$
  select g.created_by from public.games g where g.id = p_game_id and g.created_by is not null
  union
  select gp.user_id from public.game_participants gp
   where gp.game_id = p_game_id and gp.user_id is not null and gp.deleted_at is null
$$;

-- POST AUDIENCE: whose accepted friends see a posted game. DECIDED (Rand, 2026-12-01):
-- "Friends of everyone who played" = accepted friends of any registered player (recorder or live seat).
-- If that is ever changed, the ONE-LINE SWITCH to recorder-only is: replace the body line below with
--   select g.created_by from public.games g where g.id = p_game_id and g.created_by is not null
create or replace function public._v30_post_audience(p_game_id uuid)
returns table (pid uuid)
language sql
stable
security definer
set search_path = public
as $$
  select pid from public._v30_game_players(p_game_id)
$$;

-- Viewers = players always; accepted friends of the post audience ONLY while games.is_posted.
-- Group membership never counts. Unposting or unfriending drops access on the next read
-- (checked per call: get_game_note, game_notes RLS, game-photos storage RLS for photo + thumb,
-- get_game_detail friend view, list_friend_games, has_note/has_photo).
create or replace function public._v30_can_view_game_note(p_game_id uuid, p_uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null and p_game_id is not null
     and (auth.uid() is null or auth.uid() = p_uid)
     and (exists (select 1 from public._v30_game_players(p_game_id) pl where pl.pid = p_uid)
          or (exists (select 1 from public.games gx where gx.id = p_game_id and gx.is_posted)
              and exists (select 1 from public._v30_post_audience(p_game_id) a
                           join public.friendships f
                             on f.status = 'accepted'
                            and ((f.requester_id = a.pid and f.addressee_id = p_uid)
                              or (f.requester_id = p_uid and f.addressee_id = a.pid)))))
$$;

revoke all on function public._v30_object_meta_ok(text, jsonb) from public, anon, authenticated;
revoke all on function public._v30_path_game(text) from public;
revoke all on function public._v30_photo_name_ok(text) from public;
revoke all on function public._v30_is_game_recorder(uuid, uuid) from public;
revoke all on function public._v30_can_view_game_note(uuid, uuid) from public;
revoke all on function public._v30_game_players(uuid) from public, anon, authenticated;
revoke all on function public._v30_post_audience(uuid) from public, anon, authenticated;
-- storage.objects / game_notes policies run as the caller, so the caller needs EXECUTE.
grant execute on function public._v30_path_game(text) to authenticated;
grant execute on function public._v30_photo_name_ok(text) to authenticated;
grant execute on function public._v30_is_game_recorder(uuid, uuid) to authenticated;
grant execute on function public._v30_can_view_game_note(uuid, uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Trash queue trigger: an unreferenced photo is queued for removal
-- -----------------------------------------------------------------------------
create or replace function public._v30_game_notes_trash()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if old.photo_path is not null
     and (tg_op = 'DELETE' or new.photo_path is distinct from old.photo_path) then
    insert into public.game_photo_trash (path, owner_id, reason)
    values (old.photo_path, old.author_id, case when tg_op = 'DELETE' then 'note_deleted' else 'replaced' end)
    on conflict (path) do nothing;
  end if;
  if old.thumb_path is not null
     and (tg_op = 'DELETE' or new.thumb_path is distinct from old.thumb_path) then
    insert into public.game_photo_trash (path, owner_id, reason)
    values (old.thumb_path, old.author_id, case when tg_op = 'DELETE' then 'note_deleted' else 'replaced' end)
    on conflict (path) do nothing;
  end if;
  return null;
end;
$$;
revoke all on function public._v30_game_notes_trash() from public, anon, authenticated;

drop trigger if exists trg_v30_game_notes_trash on public.game_notes;
create trigger trg_v30_game_notes_trash
  after update or delete on public.game_notes
  for each row execute function public._v30_game_notes_trash();

-- -----------------------------------------------------------------------------
-- 4. RLS on game_notes (read-only for viewers; writes only through update_game_note)
-- -----------------------------------------------------------------------------
drop policy if exists "game_notes_select_viewers" on public.game_notes;
create policy "game_notes_select_viewers" on public.game_notes
  for select to authenticated
  using (public._v30_can_view_game_note(game_id, auth.uid()));

-- -----------------------------------------------------------------------------
-- 5. Storage: private bucket + storage.objects policies
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('game-photos', 'game-photos', false, 1048576, array['image/webp', 'image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "game_photos_select_viewers" on storage.objects;
create policy "game_photos_select_viewers" on storage.objects
  for select to authenticated
  using (bucket_id = 'game-photos'
         and public._v30_can_view_game_note(public._v30_path_game(name), auth.uid()));

drop policy if exists "game_photos_insert_recorder" on storage.objects;
create policy "game_photos_insert_recorder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'game-photos'
              and public._v30_photo_name_ok(name)
              and public._v30_is_game_recorder(public._v30_path_game(name), auth.uid()));

drop policy if exists "game_photos_delete_recorder" on storage.objects;
create policy "game_photos_delete_recorder" on storage.objects
  for delete to authenticated
  using (bucket_id = 'game-photos'
         and public._v30_is_game_recorder(public._v30_path_game(name), auth.uid()));

-- -----------------------------------------------------------------------------
-- 6. RPCs
-- -----------------------------------------------------------------------------
create or replace function public.get_game_note(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  n public.game_notes%rowtype;
  v_rec uuid;
  v_rec_name text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null or not public._v30_can_view_game_note(p_game_id, v_uid) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  select * into n from public.game_notes where game_id = p_game_id;
  select g.created_by, pr.display_name into v_rec, v_rec_name
    from public.games g left join public.profiles pr on pr.id = g.created_by where g.id = p_game_id;
  return jsonb_build_object('ok', true, 'game_id', p_game_id,
    'note', n.note, 'photo_path', n.photo_path, 'thumb_path', n.thumb_path, 'updated_at', n.updated_at,
    'recorder_id', v_rec, 'recorder_name', v_rec_name,
    'can_edit', public._v30_is_game_recorder(p_game_id, v_uid));
end;
$$;
revoke all on function public.get_game_note(uuid) from public, anon;
grant execute on function public.get_game_note(uuid) to authenticated;

-- 47bc911 had a 4-argument version; replace it so 3/4-argument calls stay unambiguous.
drop function if exists public.update_game_note(uuid, text, text, timestamptz);
create or replace function public.update_game_note(
  p_game_id uuid,
  p_note text,
  p_photo_path text,
  p_expected_updated_at timestamptz default null,
  p_thumb_path text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  g public.games%rowtype;
  n public.game_notes%rowtype;
  v_found boolean;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_path text := nullif(btrim(coalesce(p_photo_path, '')), '');
  v_thumb text := nullif(btrim(coalesce(p_thumb_path, '')), '');
  v_old text;
  v_old_thumb text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  select * into g from public.games where id = p_game_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  if g.created_by is distinct from v_uid then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'Only the player who recorded this game can edit its note.');
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'reason', 'note_too_long', 'message', 'Notes can be up to 500 characters.');
  end if;
  if v_path is not null and (not public._v30_photo_name_ok(v_path) or public._v30_path_game(v_path) is distinct from p_game_id) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'reason', 'photo_path', 'message', 'That photo does not belong to this game.');
  end if;
  if v_thumb is not null and (v_path is null or v_thumb = v_path or v_thumb !~ '\.(webp|jpg)$'
       or not public._v30_photo_name_ok(v_thumb) or public._v30_path_game(v_thumb) is distinct from p_game_id) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'reason', 'thumb_path', 'message', 'That thumbnail does not belong to this photo.');
  end if;

  select * into n from public.game_notes where game_id = p_game_id for update;
  v_found := found;
  if p_expected_updated_at is not null
     and (not v_found or date_trunc('milliseconds', n.updated_at) <> date_trunc('milliseconds', p_expected_updated_at)) then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'message', 'This note was changed somewhere else. Reload it and try again.',
      'updated_at', n.updated_at);
  end if;
  v_old := case when v_found then n.photo_path end;
  v_old_thumb := case when v_found then n.thumb_path end;

  if v_path is not null and v_path is distinct from v_old
     and not exists (select 1 from storage.objects o where o.bucket_id = 'game-photos' and o.name = v_path) then
    return jsonb_build_object('ok', false, 'error', 'photo_not_uploaded', 'message', 'Upload the photo first.');
  end if;
  if v_thumb is not null and v_thumb is distinct from v_old_thumb
     and not exists (select 1 from storage.objects o where o.bucket_id = 'game-photos' and o.name = v_thumb) then
    return jsonb_build_object('ok', false, 'error', 'photo_not_uploaded', 'reason', 'thumb_path', 'message', 'Upload the thumbnail first.');
  end if;
  -- v30 G1: a newly referenced object's type must match its extension and it must be <= 1 MB.
  if v_path is not null and v_path is distinct from v_old
     and exists (select 1 from storage.objects o where o.bucket_id = 'game-photos' and o.name = v_path
                   and not public._v30_object_meta_ok(o.name, o.metadata)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'reason', 'photo_path',
      'message', 'The photo must be a JPEG (.jpg) or WebP (.webp) image under 1 MB.');
  end if;
  if v_thumb is not null and v_thumb is distinct from v_old_thumb
     and exists (select 1 from storage.objects o where o.bucket_id = 'game-photos' and o.name = v_thumb
                   and not public._v30_object_meta_ok(o.name, o.metadata)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'reason', 'thumb_path',
      'message', 'The thumbnail must be a JPEG (.jpg) or WebP (.webp) image under 1 MB.');
  end if;

  if v_note is null and v_path is null then
    delete from public.game_notes where game_id = p_game_id;          -- trigger queues the old photo + thumb
    return jsonb_build_object('ok', true, 'game_id', p_game_id, 'note', null, 'photo_path', null, 'thumb_path', null,
      'updated_at', null, 'can_edit', true, 'old_photo_path', v_old, 'old_thumb_path', v_old_thumb);
  end if;

  insert into public.game_notes as t (game_id, author_id, note, photo_path, thumb_path, updated_at)
  values (p_game_id, v_uid, v_note, v_path, v_thumb, clock_timestamp())
  on conflict (game_id) do update
     set author_id = excluded.author_id, note = excluded.note, photo_path = excluded.photo_path,
         thumb_path = excluded.thumb_path, updated_at = excluded.updated_at
  returning * into n;
  delete from public.game_photo_trash where path in (v_path, v_thumb);   -- referenced again: keep them
  return jsonb_build_object('ok', true, 'game_id', p_game_id, 'note', n.note, 'photo_path', n.photo_path,
    'thumb_path', n.thumb_path, 'updated_at', n.updated_at, 'can_edit', true,
    'old_photo_path', case when v_old is distinct from v_path then v_old end,
    'old_thumb_path', case when v_old_thumb is distinct from v_thumb then v_old_thumb end);
end;
$$;
revoke all on function public.update_game_note(uuid, text, text, timestamptz, text) from public, anon;
grant execute on function public.update_game_note(uuid, text, text, timestamptz, text) to authenticated;

-- History list flags as PostgREST computed fields on games: loadMyGames can add
-- "has_note, has_photo" to its select. True only when the caller may view the note
-- (so a group member who is not a player sees false; no existence leak).
create or replace function public.has_note(g public.games)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.game_notes n where n.game_id = g.id and n.note is not null)
     and public._v30_can_view_game_note(g.id, auth.uid())
$$;
create or replace function public.has_photo(g public.games)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (select 1 from public.game_notes n where n.game_id = g.id and n.photo_path is not null)
     and public._v30_can_view_game_note(g.id, auth.uid())
$$;
revoke all on function public.has_note(public.games) from public, anon;
revoke all on function public.has_photo(public.games) from public, anon;
grant execute on function public.has_note(public.games) to authenticated;
grant execute on function public.has_photo(public.games) to authenticated;

-- -----------------------------------------------------------------------------
-- 7. v29 account deletion hooks
-- -----------------------------------------------------------------------------
-- Clears every note on games the user recorded or wrote, queues their photos and any other
-- object they uploaded to game-photos, and returns all queued paths for them.
create or replace function public._v30_clear_user_notes(p_uid uuid)
returns text[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_paths text[];
begin
  if p_uid is null then return '{}'; end if;
  delete from public.game_notes n
   where n.author_id = p_uid
      or n.game_id in (select g.id from public.games g where g.created_by = p_uid);
  -- Manager 2026-12-01: when the RECORDER deletes their account, unpost every game they recorded
  -- (nobody is left who could unpost it). The guard trigger allows this via tallyit.v30_post.
  -- A plain player's deletion unposts nothing: v29 nulls their seat user_id (+ deleted_at) and deletes
  -- their friendships and links, so only their friends lose access; other players' friends keep it.
  perform set_config('tallyit.v30_post', 'on', true);
  update public.games set is_posted = false, posted_at = null where created_by = p_uid and is_posted;
  perform set_config('tallyit.v30_post', '', true);
  insert into public.game_photo_trash (path, owner_id, reason)
  select o.name, p_uid, 'account_deleted'
    from storage.objects o
   where o.bucket_id = 'game-photos'
     and (o.owner_id = p_uid::text
          or public._v30_path_game(o.name) in (select g.id from public.games g where g.created_by = p_uid))
     and not exists (select 1 from public.game_notes n where o.name in (n.photo_path, n.thumb_path))
  on conflict (path) do update set owner_id = excluded.owner_id;
  select coalesce(array_agg(path order by path), '{}') into v_paths
    from public.game_photo_trash where owner_id = p_uid;
  return v_paths;
end;
$$;
revoke all on function public._v30_clear_user_notes(uuid) from public, anon, authenticated;

create or replace function public._v29_profiles_before_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform public._v30_clear_user_notes(old.id);
  perform public._v29_anonymize_user(old.id);
  return old;
end;
$$;
revoke all on function public._v29_profiles_before_delete() from public, anon, authenticated;

create or replace function public.delete_my_account_prepare(p_confirm text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_res jsonb;
  v_paths text[];
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if public.is_admin() then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'The admin account cannot be deleted in the app.');
  end if;
  if p_confirm is distinct from 'DELETE' then
    return jsonb_build_object('ok', false, 'error', 'invalid_confirmation', 'message', 'Type DELETE to confirm.');
  end if;
  if not public._v29_recent_sign_in(v_uid) then
    return jsonb_build_object('ok', false, 'error', 'reauth_required', 'message', 'Sign in again, then retry within 10 minutes.');
  end if;

  perform public._v30_clear_user_notes(v_uid);        -- before v29 nulls created_by
  v_res := public._v29_anonymize_user(v_uid);
  select coalesce(array_agg(path order by path), '{}') into v_paths
    from public.game_photo_trash where owner_id = v_uid;
  return v_res || jsonb_build_object('photo_paths', to_jsonb(v_paths), 'cleared_notes', true);
end;
$$;
revoke all on function public.delete_my_account_prepare(text) from public, anon;
grant execute on function public.delete_my_account_prepare(text) to authenticated;

-- -----------------------------------------------------------------------------
-- 8. export_my_data (v29 signature and grants; v30 adds games[].note)
--   games[] is unchanged: games the user recorded or played in (participant row or v24 link).
--   Each game gets 'note': {note, photo_path, updated_at, is_author} or null. Notes on games the
--   user only views as a friend are NOT exported. No signed URLs (they expire and grant access).
-- -----------------------------------------------------------------------------
create or replace function public.export_my_data()
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_t text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  v_t := v_uid::text;

  return jsonb_build_object(
    'ok', true,
    'format', 'tallyit-export-v1',
    'exported_at', now(),
    'profile', (
      select jsonb_build_object('id', p.id, 'display_name', p.display_name, 'email', p.email,
                                'friend_code', p.friend_code, 'created_at', p.created_at)
      from public.profiles p where p.id = v_uid),
    'favorites', coalesce((
      select jsonb_agg(f.game_key order by f.sort_order, f.created_at)
      from public.user_favorites f where f.user_id = v_uid), '[]'::jsonb),
    'friendships', coalesce((
      select jsonb_agg(jsonb_build_object(
               'friend_display_name', o.display_name,
               'status', fr.status,
               'direction', case when fr.requester_id = v_uid then 'sent' else 'received' end,
               'created_at', fr.created_at) order by fr.created_at)
      from public.friendships fr
      left join public.profiles o
        on o.id = case when fr.requester_id = v_uid then fr.addressee_id else fr.requester_id end
      where fr.requester_id = v_uid or fr.addressee_id = v_uid), '[]'::jsonb),
    'groups', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'name', g.name, 'role', gm.role, 'is_creator', g.created_by = v_uid,
               'joined_at', gm.joined_at, 'guest_names', g.guest_names,
               'members', (select jsonb_agg(p2.display_name order by m2.joined_at)
                           from public.group_members m2 join public.profiles p2 on p2.id = m2.user_id
                           where m2.group_id = g.id)) order by gm.joined_at)
      from public.group_members gm join public.groups g on g.id = gm.group_id
      where gm.user_id = v_uid), '[]'::jsonb),
    'games', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', g.id, 'game_type', g.game_type, 'version', g.version, 'target', g.target,
               'winner', g.winner, 'started_at', g.started_at, 'ended_at', g.ended_at,
               'created_at', g.created_at, 'edited_at', g.edited_at,
               'is_creator', g.created_by = v_uid, 'payload', g.payload, 'is_posted', g.is_posted, 'posted_at', g.posted_at,
               -- v30: the game's note (text + storage path only; no signed URLs in an export)
               'note', (select jsonb_build_object('note', n.note, 'photo_path', n.photo_path, 'thumb_path', n.thumb_path,
                                                  'updated_at', n.updated_at, 'is_author', n.author_id = v_uid)
                          from public.game_notes n where n.game_id = g.id),
               'participants', (select coalesce(jsonb_agg(jsonb_build_object(
                                  'display_name', gp.display_name, 'score', gp.score,
                                  'is_winner', gp.is_winner, 'seat_order', gp.seat_order,
                                  'is_me', gp.user_id = v_uid) order by gp.seat_order), '[]'::jsonb)
                                from public.game_participants gp where gp.game_id = g.id)
             ) order by g.ended_at desc)
      from public.games g
      where g.created_by = v_uid
         or exists (select 1 from public.game_participants gp where gp.game_id = g.id and gp.user_id = v_uid)
         or exists (select 1 from public.game_participant_links l where l.game_id = g.id and l.user_id = v_uid)),
      '[]'::jsonb),
    'game_requests', coalesce((
      select jsonb_agg(jsonb_build_object('game_name', r.game_name, 'website_url', r.website_url,
                                          'status', r.status, 'created_at', r.created_at) order by r.created_at)
      from public.game_requests r where r.requester_id = v_uid), '[]'::jsonb),
    'community_variations', coalesce((
      select jsonb_agg(jsonb_build_object('game_key', cv.game_key, 'name', cv.name, 'tagline', cv.tagline,
                                          'differences', cv.differences, 'created_at', cv.created_at) order by cv.created_at)
      from public.community_variations cv where cv.author_id = v_uid), '[]'::jsonb),
    'play_events', coalesce((
      select jsonb_agg(jsonb_build_object('game_key', e.game_key, 'variation_key', e.variation_key,
                                          'player_count', e.player_count, 'created_at', e.created_at) order by e.created_at)
      from public.game_play_events e where e.user_id = v_uid), '[]'::jsonb)
  );
end;
$$;
revoke all on function public.export_my_data() from public, anon;
grant execute on function public.export_my_data() to authenticated;

-- =============================================================================
-- 9. Friends' game summaries. 38a2bd4 shipped this as "games with a note or photo" (pending Rand);
--    UI 2026-12-01 switched it to the POSTED rule: a player's accepted friends see the game summary,
--    note and photo only while the recorder has the game posted (games.is_posted). Players always see.
--    This whole section is one commit and can be dropped by reverting it. If it was applied
--    and then dropped: drop function public.list_friend_games(uuid,timestamptz,uuid,int),
--    public._v30_game_summary(uuid,uuid), public._v30_can_read_note_game(uuid,uuid);
--    then re-run sections 1-8 (re-apply the file) to restore get_game_note without 'game'.
--
--    Rules (checked per game on every read, so unfriending drops access on the next read):
--    - A caller may read a game summary when can_view_game() (recorder, participant, group member),
--      OR when _v30_can_view_game_note() is true (player, or accepted friend of a player AND posted).
--    - Note fields inside a summary are filled only for note viewers.
--    - players[] never carries user_id; deleted seats show deleted:true; guest names are shown as recorded.
--    - list_friend_games lists ONLY the friend's POSTED games (note or not), for every caller.
-- =============================================================================
create or replace function public._v30_can_read_note_game(p_game_id uuid, p_uid uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_uid is not null and p_game_id is not null
     and (auth.uid() is null or auth.uid() = p_uid)
     and (public.can_view_game(p_game_id, p_uid) or public._v30_can_view_game_note(p_game_id, p_uid))
$$;
revoke all on function public._v30_can_read_note_game(uuid, uuid) from public, anon, authenticated;

-- Internal: one game row in the shape UI asked for. Callers check access first.
create or replace function public._v30_game_summary(p_game_id uuid, p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'game_id', g.id, 'game_type', g.game_type, 'version', g.version, 'ended_at', g.ended_at,
    'is_posted', g.is_posted, 'posted_at', g.posted_at,
    'players', coalesce((
      select jsonb_agg(jsonb_build_object(
               'display_name', x.display_name, 'score', x.score, 'place', x.place,
               'is_winner', x.is_winner, 'is_me', x.is_me, 'deleted', x.deleted) order by x.seat_order, x.id)
      from (select gp.id, gp.seat_order, gp.display_name, gp.score, gp.is_winner,
                   (gp.user_id = p_uid and gp.deleted_at is null) is true as is_me,
                   gp.deleted_at is not null as deleted,
                   rank() over (order by gp.is_winner desc, gp.score desc) as place
              from public.game_participants gp where gp.game_id = g.id) x), '[]'::jsonb),
    'winner_name', g.winner,
    'i_played', (g.created_by = p_uid
                 or exists (select 1 from public.game_participants gp
                             where gp.game_id = g.id and gp.user_id = p_uid and gp.deleted_at is null)) is true,
    'recorder_id', g.created_by,
    'recorder_name', pr.display_name,
    'has_note', v.ok and n.note is not null,
    'has_photo', v.ok and n.photo_path is not null,
    'note', case when v.ok then n.note end,
    'photo_path', case when v.ok then n.photo_path end,
    'thumb_path', case when v.ok then n.thumb_path end,
    'can_edit', (g.created_by = p_uid) is true,
    'note_updated_at', case when v.ok then n.updated_at end)
  from public.games g
  left join public.profiles pr on pr.id = g.created_by
  left join public.game_notes n on n.game_id = g.id
  cross join lateral (select public._v30_can_view_game_note(g.id, p_uid) as ok) v
  where g.id = p_game_id
$$;
revoke all on function public._v30_game_summary(uuid, uuid) from public, anon, authenticated;

create or replace function public.get_game_note(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  n public.game_notes%rowtype;
  v_rec uuid;
  v_rec_name text;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null or not public._v30_can_view_game_note(p_game_id, v_uid) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  select * into n from public.game_notes where game_id = p_game_id;
  select g.created_by, pr.display_name into v_rec, v_rec_name
    from public.games g left join public.profiles pr on pr.id = g.created_by where g.id = p_game_id;
  return jsonb_build_object('ok', true, 'game_id', p_game_id,
    'note', n.note, 'photo_path', n.photo_path, 'thumb_path', n.thumb_path, 'updated_at', n.updated_at,
    'recorder_id', v_rec, 'recorder_name', v_rec_name,
    'can_edit', public._v30_is_game_recorder(p_game_id, v_uid),
    'game', case when public._v30_can_read_note_game(p_game_id, v_uid)
                 then public._v30_game_summary(p_game_id, v_uid) end);
end;
$$;
revoke all on function public.get_game_note(uuid) from public, anon;
grant execute on function public.get_game_note(uuid) to authenticated;

-- list_friend_games: one friend's POSTED games, newest first (keyset on ended_at, id).
--   p_friend_id must be an accepted friend of the caller, or the caller.
--   -> {ok:true, total, games[], next_cursor:{ended_at, id}|null}
--   | {ok:false, error:'not_signed_in'|'invalid_input'|'not_friends', message}
create or replace function public.list_friend_games(
  p_friend_id uuid,
  p_before_ended_at timestamptz default null,
  p_before_id uuid default null,
  p_limit int default 10
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 50);
  v_total int;
  v_ids uuid[];
  v_ends timestamptz[];
  v_more boolean;
  v_games jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_friend_id is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Pick a friend.');
  end if;
  if p_friend_id <> v_uid and not public._v24_are_friends(v_uid, p_friend_id) then
    return jsonb_build_object('ok', false, 'error', 'not_friends', 'message', 'You can only see games of your friends.');
  end if;

  with fg as (
    select g.id, g.ended_at
      from public.games g
     where g.is_posted
       and (g.created_by = p_friend_id
            or exists (select 1 from public.game_participants gp
                        where gp.game_id = g.id and gp.user_id = p_friend_id and gp.deleted_at is null))
       and public._v30_can_view_game_note(g.id, v_uid)
  ), pg as (
    select id, ended_at from fg
     where p_before_ended_at is null
        or (ended_at, id) < (p_before_ended_at, coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid))
     order by ended_at desc, id desc
     limit v_limit + 1
  )
  select (select count(*) from fg),
         (select array_agg(id order by ended_at desc, id desc) from pg),
         (select array_agg(ended_at order by ended_at desc, id desc) from pg)
    into v_total, v_ids, v_ends;
  v_more := coalesce(cardinality(v_ids), 0) > v_limit;
  if v_more then
    v_ids := v_ids[1:v_limit]; v_ends := v_ends[1:v_limit];
  end if;
  select coalesce(jsonb_agg(public._v30_game_summary(u.id, v_uid) order by u.o), '[]'::jsonb)
    into v_games from unnest(coalesce(v_ids, '{}')) with ordinality as u(id, o);

  return jsonb_build_object('ok', true, 'total', v_total, 'games', v_games,
    'next_cursor', case when v_more then jsonb_build_object('ended_at', v_ends[v_limit], 'id', v_ids[v_limit]) end);
end;
$$;
revoke all on function public.list_friend_games(uuid, timestamptz, uuid, int) from public, anon;
grant execute on function public.list_friend_games(uuid, timestamptz, uuid, int) to authenticated;

-- =============================================================================
-- 10. Posting (UI 2026-12-01): set_game_posted + is_posted in get_game_detail
-- =============================================================================
-- set_game_posted(p_game_id, p_posted) -> {ok:true, game_id, is_posted, posted_at}
--   | {ok:false, error:'not_signed_in'|'invalid_input'|'not_found'|'forbidden', message}
--   Recorder only (games.created_by = auth.uid(); created_by NULL = nobody). Idempotent, so the
--   v28 pending pattern can resend it; not_found / forbidden / invalid_input are terminal.
create or replace function public.set_game_posted(p_game_id uuid, p_posted boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  g public.games%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null or p_posted is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Pick a game and posted true or false.');
  end if;
  select * into g from public.games where id = p_game_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  if g.created_by is distinct from v_uid then
    return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'Only the player who recorded this game can post it.');
  end if;
  if g.is_posted is distinct from p_posted then
    perform set_config('tallyit.v30_post', 'on', true);
    update public.games set is_posted = p_posted, posted_at = case when p_posted then now() end
     where id = p_game_id
     returning * into g;
    perform set_config('tallyit.v30_post', '', true);
  end if;
  return jsonb_build_object('ok', true, 'game_id', p_game_id, 'is_posted', g.is_posted, 'posted_at', g.posted_at);
end;
$$;
revoke all on function public.set_game_posted(uuid, boolean) from public, anon;
grant execute on function public.set_game_posted(uuid, boolean) to authenticated;

-- Friend view of get_game_detail never carries account ids (user_id / userId at any depth).
create or replace function public._v30_strip_user_ids(j jsonb)
returns jsonb
language sql
immutable
set search_path = public
as $$
  select case jsonb_typeof(j)
    when 'object' then (select coalesce(jsonb_object_agg(k, public._v30_strip_user_ids(v)), '{}'::jsonb)
                          from jsonb_each(j) e(k, v) where k not in ('user_id', 'userId'))
    when 'array'  then (select coalesce(jsonb_agg(public._v30_strip_user_ids(v) order by o), '[]'::jsonb)
                          from jsonb_array_elements(j) with ordinality a(v, o))
    else j end
$$;
revoke all on function public._v30_strip_user_ids(jsonb) from public, anon, authenticated;

-- get_game_detail: v26 body and grants. Players / group members: unchanged + is_posted, posted_at,
-- read_only, viewer. Accepted friends of a player: posted games only, read-only, ids stripped.
-- Everyone else (and friends of unposted games): forbidden, as before.
create or replace function public.get_game_detail(p_game_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  g public.games%rowtype;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_game_id is null then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  select * into g from public.games where id = p_game_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Game not found.');
  end if;
  if g.created_by = v_uid or public.can_view_game(g.id, v_uid) then
    -- players and group members: unchanged v26/v29 shape, plus is_posted / posted_at
    return jsonb_build_object('ok', true, 'game', public._v26_game_json(g.id, v_uid)
      || jsonb_build_object('is_posted', g.is_posted, 'posted_at', g.posted_at, 'read_only', g.created_by is distinct from v_uid,
                            'viewer', case when g.created_by = v_uid then 'recorder' else 'player' end));
  end if;
  -- accepted friend of a player, game posted: read-only copy without account ids
  if g.is_posted and public._v30_can_view_game_note(g.id, v_uid) then
    return jsonb_build_object('ok', true, 'game', public._v30_strip_user_ids(public._v26_game_json(g.id, v_uid))
      || jsonb_build_object('is_posted', true, 'posted_at', g.posted_at, 'read_only', true,
                            'can_edit', false, 'is_owner', false, 'viewer', 'friend'));
  end if;
  return jsonb_build_object('ok', false, 'error', 'forbidden', 'message', 'You are not part of this game.');
end;
$$;
revoke all on function public.get_game_detail(uuid) from public;
grant execute on function public.get_game_detail(uuid) to anon, authenticated;

-- =============================================================================
-- 11. Friends Feed (inside the Friends tab; Rand 2026-12-01). Manager's calls 2026-12-01:
--     the caller's own recorded games are excluded; a friend's game is included even when a
--     non-friend recorded it (UI shows "with X"); no new-post dot / read state in v1.
-- =============================================================================
-- list_feed_games(p_before_posted_at, p_before_id, p_limit default 20, clamped 1..50)
--   -> {ok:true, games:[...], next_cursor:{posted_at, id} | null}   (no total)
--    | {ok:false, error:'not_signed_in'|'invalid_input', message}
-- Membership (Manager 2026-12-01): posted AND not recorded by the caller AND (the recorder is an
--   ACCEPTED friend of the caller OR some seat with user_id set and deleted_at null belongs to an
--   accepted friend). The caller's own seat never qualifies a game by itself (a game the caller sat
--   in with no friend involved is hidden; it is in History). Always a subset of
--   _v30_can_view_game_note (every feed game opens in detail); i_played is true when the caller sat in it.
--   Group membership never counts. Set-based: one friend list, an index range per friend for
--   "recorded by a friend" (idx_games_feed_recorder), the live-seat index for "a friend sat in it",
--   union = one row per game. Order posted_at desc, id desc; keyset strictly before the cursor.
--   A re-post (unpost then post) gets a new posted_at and moves back to the top.
-- Item = list_friend_games summary without note, photo_path, recorder_id, can_edit, plus
--   recorder_is_friend, via_friend_name (null when the recorder is a friend; otherwise the seat
--   name of one friend who played, first by lower(name), then seat order), note_excerpt (<= 200
--   chars, cut at a word boundary when possible), note_truncated. thumb_path, posted_at,
--   recorder_name, i_played come from the summary. No account ids.
create index if not exists idx_games_feed_recorder
  on public.games (created_by, posted_at desc, id desc) where is_posted;
-- Seat-side feed key. "A friend sat in it" cannot be ordered by posted_at through an index on
-- game_participants alone (posted_at lives on games), which at 200 friends x 500 posts meant joining
-- ~200k seats per page (~420 ms). game_participants.game_posted_at mirrors games.posted_at
-- (null while unposted), maintained ONLY by triggers: a seat copies it from its game on every
-- insert/update (clients cannot set it), and a games posted_at change rewrites its seats.
-- Then each friend is one short index range, like idx_games_feed_recorder.
alter table public.game_participants add column if not exists game_posted_at timestamptz;
create index if not exists idx_game_participants_feed
  on public.game_participants (user_id, game_posted_at desc, game_id desc)
  where user_id is not null and deleted_at is null and game_posted_at is not null;

create or replace function public._v30_seat_posted_at()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.game_posted_at := (select g.posted_at from public.games g where g.id = new.game_id);
  return new;
end;
$$;
revoke all on function public._v30_seat_posted_at() from public, anon, authenticated;
drop trigger if exists trg_v30_seat_posted_at on public.game_participants;
create trigger trg_v30_seat_posted_at
  before insert or update on public.game_participants
  for each row execute function public._v30_seat_posted_at();

create or replace function public._v30_games_sync_seat_posted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.game_participants set game_posted_at = new.posted_at
   where game_id = new.id and game_posted_at is distinct from new.posted_at;
  return null;
end;
$$;
revoke all on function public._v30_games_sync_seat_posted() from public, anon, authenticated;
drop trigger if exists trg_v30_games_sync_seat_posted on public.games;
create trigger trg_v30_games_sync_seat_posted
  after update of is_posted, posted_at on public.games
  for each row when (old.posted_at is distinct from new.posted_at)
  execute function public._v30_games_sync_seat_posted();

-- backfill (no-op on re-apply)
update public.game_participants gp set game_posted_at = g.posted_at
  from public.games g where g.id = gp.game_id and gp.game_posted_at is distinct from g.posted_at;

create or replace function public._v30_note_excerpt(p_note text)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_note is null then null
    when char_length(p_note) <= 200 then p_note
    when substr(p_note, 201, 1) ~ '\s' then rtrim(left(p_note, 200))
    else coalesce(nullif(rtrim(regexp_replace(left(p_note, 200), '\s+\S*$', '')), ''), left(p_note, 200))
  end
$$;
revoke all on function public._v30_note_excerpt(text) from public, anon, authenticated;

create or replace function public._v30_feed_item(p_game_id uuid, p_uid uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  with s as (select public._v30_game_summary(p_game_id, p_uid) j),
  g as (select created_by from public.games where id = p_game_id),
  rf as (select (g.created_by is not null and public._v24_are_friends(p_uid, g.created_by)) as ok from g),
  n as (select note from public.game_notes where game_id = p_game_id)
  select (s.j - 'note' - 'photo_path' - 'recorder_id' - 'can_edit')
    || jsonb_build_object(
         'recorder_is_friend', rf.ok,
         'via_friend_name', case when rf.ok then null else (
            select gp.display_name from public.game_participants gp
             where gp.game_id = p_game_id and gp.user_id is not null and gp.deleted_at is null
               and gp.user_id <> p_uid
               and exists (select 1 from public.friendships f where f.status = 'accepted'
                            and ((f.requester_id = p_uid and f.addressee_id = gp.user_id)
                              or (f.addressee_id = p_uid and f.requester_id = gp.user_id)))
             order by lower(gp.display_name), gp.seat_order, gp.id limit 1) end,
         'note_excerpt', public._v30_note_excerpt((select note from n)),
         'note_truncated', coalesce(char_length((select note from n)) > 200, false))
  from s, rf
$$;
revoke all on function public._v30_feed_item(uuid, uuid) from public, anon, authenticated;

create or replace function public.list_feed_games(
  p_before_posted_at timestamptz default null,
  p_before_id uuid default null,
  p_limit int default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v_bid uuid := coalesce(p_before_id, 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid);
  v_ids uuid[];
  v_ats timestamptz[];
  v_more boolean;
  v_games jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'not_signed_in', 'message', 'Sign in first.');
  end if;
  if p_before_id is not null and p_before_posted_at is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Cursor needs posted_at and id.');
  end if;

  with fr as (
    select case when f.requester_id = v_uid then f.addressee_id else f.requester_id end as fid
      from public.friendships f
     where f.status = 'accepted' and (f.requester_id = v_uid or f.addressee_id = v_uid)
  ), c as (
    -- recorded by a friend: one index range per friend, top (limit+1) each
    select x.id, x.posted_at
      from fr cross join lateral (
        select g.id, g.posted_at from public.games g
         where g.created_by = fr.fid and g.is_posted and fr.fid <> v_uid
           and (p_before_posted_at is null or (g.posted_at, g.id) < (p_before_posted_at, v_bid))
         order by g.posted_at desc, g.id desc
         limit v_limit + 1) x
    union
    -- a friend has a live seat, not recorded by the caller: one index range per friend on
    -- idx_game_participants_feed, distinct games, top (limit+1) each
    select y.id, y.posted_at
      from (select distinct fid from fr where fid <> v_uid) u
      cross join lateral (
        select distinct gp.game_id as id, gp.game_posted_at as posted_at
          from public.game_participants gp
          join public.games g on g.id = gp.game_id and g.is_posted and g.created_by is distinct from v_uid
         where gp.user_id = u.fid and gp.deleted_at is null and gp.game_posted_at is not null
           and (p_before_posted_at is null or (gp.game_posted_at, gp.game_id) < (p_before_posted_at, v_bid))
         order by gp.game_posted_at desc, gp.game_id desc
         limit v_limit + 1) y
  ), pg as (
    select id, posted_at from c order by posted_at desc, id desc limit v_limit + 1
  )
  select array_agg(id order by posted_at desc, id desc), array_agg(posted_at order by posted_at desc, id desc)
    into v_ids, v_ats from pg;

  v_more := coalesce(cardinality(v_ids), 0) > v_limit;
  if v_more then
    v_ids := v_ids[1:v_limit]; v_ats := v_ats[1:v_limit];
  end if;
  select coalesce(jsonb_agg(public._v30_feed_item(u.id, v_uid) order by u.o), '[]'::jsonb)
    into v_games from unnest(coalesce(v_ids, '{}')) with ordinality as u(id, o);

  return jsonb_build_object('ok', true, 'games', v_games,
    'next_cursor', case when v_more then jsonb_build_object('posted_at', v_ats[v_limit], 'id', v_ids[v_limit]) end);
end;
$$;
revoke all on function public.list_feed_games(timestamptz, uuid, int) from public, anon;
grant execute on function public.list_feed_games(timestamptz, uuid, int) to authenticated;
