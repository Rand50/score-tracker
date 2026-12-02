# Brief: v30 game notes, photos, posting and Friends Feed (Backend)

Status: on `backend/v30-game-notes`, not applied live. Release & QA applies. This brief records the v30
server contract for UI and Release & QA; the SQL header of `supabase_v30_game_notes.sql` is the full spec.

## G1 (2026-12-02, STM-37): JPEG thumbnails for iPhone

Why: if iOS Safari cannot encode WebP from a canvas, the client used to drop the thumbnail (the server
took only `.webp` thumbs), so iPhone photos showed the camera placeholder in the Feed.

### Contract (UI and Backend must match)
| Object | Path | Extension | Content-Type | Max size |
|---|---|---|---|---|
| Photo | `{game_id}/{uuid}.{ext}` | `webp` or `jpg` | `image/webp` / `image/jpeg` | 1048576 bytes (bucket cap) |
| Thumb | `{game_id}/{another uuid}.{ext}` | `webp` or `jpg` | `image/webp` / `image/jpeg` | 1048576 bytes (same cap; a 176 px thumb is ~5-30 KB) |

- `game_id` = the `games.id` uuid; `uuid` = lowercase v4 from `crypto.randomUUID()`; the thumb uses a NEW
  uuid, never the photo's path. Exact regex (server, Edge Function and adapter):
  `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$`
- Lowercase `.jpg` only. `.jpeg`, `.JPG`, `.png`, `.heic`, `_thumb` suffixes are refused (storage policy 42501
  on upload; `update_game_note` -> `invalid_input`, reason `thumb_path`).
- Extension must match the uploaded `contentType` (`.webp` = `image/webp`, `.jpg` = `image/jpeg`). The photo and
  thumb extensions are independent (e.g. webp photo + jpg thumb is fine).
- Order: 1) upload the photo, 2) upload the thumb (both `upsert: false`), 3) call
  `update_game_note(p_game_id, p_note, p_photo_path, p_expected_updated_at, p_thumb_path)`. Uploading
  after the RPC gives `photo_not_uploaded`. If the thumb upload fails, call the RPC with `p_thumb_path: null`
  (the photo still works; the Feed falls back to a placeholder).
- Server errors: `{ok:false, error:'invalid_input', reason:'thumb_path'|'photo_path', message}` for a bad name,
  folder, type mismatch or > 1 MB; `{ok:false, error:'photo_not_uploaded', reason:'thumb_path'}` if missing.

### Server changes (supabase_v30_game_notes.sql)
- `game_notes_thumb_in_folder` check: `\.webp$` -> `\.(webp|jpg)$`. Re-apply upgrades an older webp-only
  constraint (drop + add, guarded by `pg_get_constraintdef`), a no-op once current; widening never fails.
- `update_game_note`: thumb extension `(webp|jpg)`; new internal helper `_v30_object_meta_ok(name, metadata)`
  checks a NEWLY referenced photo/thumb's Storage metadata (`mimetype` matches the extension, `size` <= 1048576).
  Absent keys are not checked; resending the current photo/thumb (keep) is not re-checked.
- Unchanged and already `.jpg`-ready: bucket `game-photos` (private, 1048576, `image/webp` + `image/jpeg`),
  storage policies (`_v30_photo_name_ok`), trash trigger, `export_my_data` (`games[].note.thumb_path`),
  `_v30_clear_user_notes` / `delete_my_account_prepare` (`photo_paths` covers every object in her folders),
  delete-account Edge Function filter, `getGamePhotoUrl(s)` in `v3/social_auth.js`.

### Tests (local PG17, stock and under pg-safeupdate as login role authenticator)
- `tests/v30_jpg_thumbs_scenarios.sql` (new): uploads, accept webp/jpg, reject other extensions, other folder,
  non-recorder, oversize (1048577) and exact cap (1048576), type mismatch for photo and thumb, table check,
  Feed + friend read of a jpg thumb, export, account deletion `photo_paths` incl. an orphan jpg, cleanup,
  upgrade of a webp-only constraint on re-apply.
- `tests/v30_sql_scenarios.sql` T3 now: `.jpeg`/`.png` rejected, `.jpg` passes the path check.
- Node: delete-account `photoPaths` keeps `.jpg` thumbs and drops `.jpeg`/`.JPG`/`.png`/`_thumb`; adapter signs `.jpg`.
- `tests/run_v30_sql.sh`: `SAFEUPDATE=1` mode, `PGDATA_V30` / `PGPORT_V30` / `OUT_V30` overrides, applies
  `supabase_v29_1_safeupdate_fix.sql` after v29 when it is in the tree.

### Dry-run plan (Release & QA only)
1. Prereqs live: v29 + v29.1 (`pg_get_functiondef('public._v29_anonymize_user(uuid)'::regprocedure)` contains
   `delete from _v29_games where true`).
2. Local: `SAFEUPDATE=1 bash tests/run_v30_sql.sh` and `bash tests/run_v30_sql.sh` on the release tree; all green.
3. Live dry run: `BEGIN; \i supabase_v30_game_notes.sql;` then check
   `select pg_get_constraintdef(oid) from pg_constraint where conname = 'game_notes_thumb_in_folder'` contains `(webp|jpg)`,
   `to_regprocedure('public._v30_object_meta_ok(text,jsonb)') is not null`,
   `has_function_privilege('authenticated','public._v30_object_meta_ok(text,jsonb)','execute') = false`; `ROLLBACK;`.
4. After the real apply, through PostgREST as the QA account on a QA-recorded game: upload a 176 px JPEG to
   `{game}/{uuid}.jpg` with `contentType: image/jpeg`, then `update_game_note` with it as `p_thumb_path` -> ok;
   a `.jpeg` name -> upload 403. Clean up with `update_game_note(game, null, null)` and remove the objects.

### Rollback
- Back to webp-only thumbs: first `select count(*) from public.game_notes where thumb_path like '%.jpg'` (must be 0,
  or set those `thumb_path` to null; the trigger queues them), then drop/re-add `game_notes_thumb_in_folder` with
  `\.webp$` and restore `v_thumb !~ '\.webp$'` in `update_game_note`.
- `_v30_object_meta_ok` only narrows; to remove it re-create `update_game_note` without the two metadata checks,
  then `drop function public._v30_object_meta_ok(text, jsonb)`.
- Re-applying `supabase_v29_account_deletion.sql` (full v30 rollback) must be followed by
  `supabase_v29_1_safeupdate_fix.sql`, or live account deletion fails again with 21000.
- No data is lost by any of these; client must then stop sending `.jpg` thumbs (it drops the thumb instead).
