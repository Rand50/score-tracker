# v31 game-photos sweep (Edge Function `sweep-game-photos`)

Branch `backend/v31-photo-sweep` (base main 391f530, live v30 + v30.1 SQL). Built 2026-12-04; Rand approved
**building** it at 7:59 PM ET (relayed by Manager). Ships after the v36 UI polish release.
**Nothing here has touched live.** The function deploy and any live SQL need Rand's own words at ship time
(through Manager); the optional cron SQL needs its own go. Release & QA is the only operator.

## What it does

1. **Trash pass:** every path in `public.game_photo_trash` is removed from the `game-photos` bucket, then its row.
   A queued path that a `game_notes` row references again is **kept** and its queue row is dropped.
2. **Orphan pass:** every `game-photos` object older than **7 days** that no `game_notes.photo_path` /
   `thumb_path` references (and that is not queued) is removed. `.webp` and `.jpg` (v30 G1) both count.
   Only names `{game uuid}/{uuid}.webp|.jpg` are ever deleted; anything else is counted as `unrecognized`.

References are re-checked right before every Storage delete batch. A trash row goes only after Storage
reports its path deleted or missing. `dry_run` defaults to **true**.

## Files

| File | Purpose |
|---|---|
| `supabase/functions/sweep-game-photos/core.mjs` | pure logic (auth, batching, sweep) |
| `supabase/functions/sweep-game-photos/index.ts` | Deno adapter (service-role client, RPCs, Storage `remove()`) |
| `supabase/config.toml` | `[functions.sweep-game-photos] verify_jwt = false` |
| `supabase_v31_photo_sweep.sql` / `_rollback.sql` | 4 service_role-only RPCs / drop them |
| `supabase_v31_photo_sweep_cron.sql` / `_cron_rollback.sql` | OPTIONAL daily schedule / unschedule |
| `tests/sweep_game_photos_fn.test.js` | Node tests for the core (CI `unit` job) |
| `tests/run_v31_sql.sh`, `tests/v31_photo_sweep_scenarios.sql`, `tests/v31_cron_stub.sql` | PG17 harness (stock and `SAFEUPDATE=1`) |

## API

`POST /functions/v1/sweep-game-photos`, header `x-sweep-secret: <SWEEP_GAME_PHOTOS_SECRET>`,
body `{"dry_run": false, "batch_size": 100, "max_batches": 10}` (all optional; `batch_size` 1..1000,
`max_batches` 1..100 per pass).

| Status | Body |
|---|---|
| 200 | `{ok:true, dry_run, batch_size, max_batches, grace_seconds:604800, trash:{...}, orphans:{...}}` |
| 502 | `{ok:false, error:'partial', ...same}` (a batch failed; its rows/objects were kept) |
| 400 | `bad_request` (not a JSON object) |
| 401 | `unauthorized` (no secret header; `Authorization` is ignored: user JWTs and keys never grant access) |
| 403 | `forbidden` (wrong secret, constant-time compare) |
| 405 | `method_not_allowed` (anything but POST; no CORS) |
| 500 | `misconfigured` (secret unset or < 32 chars, or Supabase env missing) |

`trash`: `batches, scanned, candidates, referenced_skipped, invalid, bytes, deleted, not_found, rows_removed, referenced_dropped, errors, more`.
`orphans`: `batches, scanned, candidates, referenced_skipped, unrecognized, bytes, deleted, not_found, errors, more`.
`more:true` means the run hit `max_batches`; run again.

## Live steps (Release & QA, only after Rand's own words through Manager)

Never print the secret. Keep it in a mode-600 file, e.g. `/home/box/secrets/sweep_game_photos_secret`.
`F=https://lezfdnqqfejqyxqwlcfg.supabase.co/functions/v1/sweep-game-photos`

**0. Before counts** (SQL console):
```sql
select count(*) trash_rows from public.game_photo_trash;
select count(*) objects, coalesce(sum(case when metadata->>'size' ~ '^[0-9]+$' then (metadata->>'size')::bigint end),0) bytes
  from storage.objects where bucket_id = 'game-photos';
-- referenced objects that exist (must be identical after the run)
select count(*) refs_present from public.game_notes n
  join storage.objects o on o.bucket_id = 'game-photos' and o.name in (n.photo_path, n.thumb_path);
-- referenced paths with no object (should be 0; must not grow)
select count(*) refs_missing from (select photo_path p from public.game_notes where photo_path is not null
  union all select thumb_path from public.game_notes where thumb_path is not null) r
  where not exists (select 1 from storage.objects o where o.bucket_id = 'game-photos' and o.name = r.p);
```

**1. SQL (dry run, then apply):** `BEGIN; \i supabase_v31_photo_sweep.sql;` then
```sql
select proname, prosecdef, proconfig, proacl from pg_proc
 where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%' order by 1;   -- 4 rows, secdef t, search_path=public
select bool_and(not has_function_privilege('anon', oid, 'execute') and not has_function_privilege('authenticated', oid, 'execute')
  and has_function_privilege('service_role', oid, 'execute')) from pg_proc
 where pronamespace = 'public'::regnamespace and proname like 'sweep\_photos\_%';             -- t
```
`ROLLBACK;` confirm the 4 functions are gone, then apply for real the same way with `COMMIT;`. Also prove
PostgREST refuses it for a user: `POST /rest/v1/rpc/sweep_photos_list_orphans` with the QA account's token
must return 401/403 (permission denied), never data.

**2. Secret (names only here):**
```bash
umask 077; openssl rand -hex 32 > /home/box/secrets/sweep_game_photos_secret
supabase secrets set --project-ref lezfdnqqfejqyxqwlcfg \
  --env-file <(printf 'SWEEP_GAME_PHOTOS_SECRET=%s\n' "$(cat /home/box/secrets/sweep_game_photos_secret)")
supabase secrets list --project-ref lezfdnqqfejqyxqwlcfg | grep SWEEP_GAME_PHOTOS_SECRET   # name + digest only
```

**3. Deploy:** `supabase functions deploy sweep-game-photos --no-verify-jwt --project-ref lezfdnqqfejqyxqwlcfg`

**4. Refusals** (expect 401, 401, 403, 405):
```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$F" -d '{}'
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$F" -H "Authorization: Bearer $QA_ACCESS_TOKEN" -d '{}'   # QA user JWT
curl -s -o /dev/null -w '%{http_code}\n' -X POST "$F" -H 'x-sweep-secret: wrong' -d '{}'
curl -s -o /dev/null -w '%{http_code}\n' "$F"
```

**5. Dry run** (changes nothing):
```bash
curl -sS -X POST "$F" -H 'Content-Type: application/json' \
  -H @<(printf 'x-sweep-secret: %s\n' "$(cat /home/box/secrets/sweep_game_photos_secret)") -d '{"dry_run":true}'
```
Expected shape (numbers depend on live data):
`{"ok":true,"dry_run":true,"batch_size":100,"max_batches":10,"grace_seconds":604800,"trash":{"batches":1,"scanned":N,"candidates":c,"referenced_skipped":r,"invalid":0,"bytes":b,"deleted":0,"not_found":0,"rows_removed":0,"referenced_dropped":0,"errors":0,"more":false},"orphans":{"batches":k,"scanned":M,"candidates":M,"referenced_skipped":0,"unrecognized":u,"bytes":b2,"deleted":0,"not_found":0,"errors":0,"more":false}}`
Check: `trash.scanned` = trash_rows from step 0; `orphans.candidates` =
`select jsonb_array_length(public.sweep_photos_list_orphans(1000)->'items');` minus unrecognized names; re-run
step 0: every count unchanged.

**6. Real run:** same curl with `-d '{"dry_run":false}'`. Expect 200 `ok:true`, `errors:0`,
`trash.rows_removed + trash.referenced_dropped = trash.scanned - trash.invalid`, `orphans.deleted + orphans.not_found = orphans.candidates`.
If `more:true`, repeat. Then run it **again**: every `deleted`, `rows_removed` and `scanned` is 0 (idempotent).

**7. Verify:** re-run step 0. `trash_rows` = 0 (or only `invalid` rows), `refs_present` and `refs_missing`
unchanged, objects/bytes down by the reported amounts; `select jsonb_array_length(public.sweep_photos_list_orphans(1000)->'items')` = 0.
Smoke in the app: the QA account's posted game with a photo still shows its thumb in Feed and the photo in History.
Function logs: `[sweep-game-photos] done {...}` with the same counts, no secret.

**8. Optional daily cron (separate go from Rand):** enable pg_cron and pg_net if not already
(Dashboard > Integrations). Create the Vault secret with the SAME value, piping SQL on stdin so the value never
appears in argv, chat, or files other than the mode-600 one:
```bash
printf "select vault.create_secret('%s', 'sweep_game_photos_secret', 'x-sweep-secret for sweep-game-photos');\n" \
  "$(cat /home/box/secrets/sweep_game_photos_secret)" | psql "$LIVE_DB_URL" -v ON_ERROR_STOP=1 -q
```
Then apply `supabase_v31_photo_sweep_cron.sql` (it refuses to run if the Vault secret is missing). Verify:
```sql
select jobid, jobname, schedule, active from cron.job where jobname = 'sweep-game-photos-daily';   -- 1 row, '30 8 * * *'
-- after the first run (08:30 UTC = 3:30 AM EST / 4:30 AM EDT):
select status, return_message, start_time from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'sweep-game-photos-daily') order by start_time desc limit 1;
select status_code, content from net._http_response order by created desc limit 1;   -- 200 {"ok":true,...}; kept ~6 h
```

## Rollback

1. Unschedule: apply `supabase_v31_photo_sweep_cron_rollback.sql` (no-op when not scheduled). Optional, only when
   retiring the sweep: `delete from vault.secrets where name = 'sweep_game_photos_secret';`
2. Undeploy: `supabase functions delete sweep-game-photos --project-ref lezfdnqqfejqyxqwlcfg`, then
   `supabase secrets unset SWEEP_GAME_PHOTOS_SECRET --project-ref lezfdnqqfejqyxqwlcfg`.
3. SQL: apply `supabase_v31_photo_sweep_rollback.sql` (drops the 4 RPCs; exact prior schema, tested).
Objects already removed from Storage cannot be restored. Nothing else in the app depends on v31: account
deletion keeps removing its own photos, and queued objects simply stay in Storage again.

## Recommendation: pg_cron, daily 08:30 UTC

Orphans come from failed client deletes, replaced photos, deleted games, and dashboard account deletions; nobody
sees them, so manual runs get forgotten (the queue has only grown since v30). Volume is small (one photo + one
thumb per note), so one run of 10 x 100 per pass covers far more than a day's churn; the 7-day grace and the
re-check make a daily run safe. 3:30 AM ET is the quietest hour. Do the manual dry run and one real run at ship
time first, then schedule.

## Accepted risk

The re-check and the Storage delete are two calls, so a note that starts referencing a **queued** path in the
milliseconds between them would point at a removed object (placeholder thumb). Only `update_game_note` can do
that, and it needs the object to exist and the user to re-save the very path that was just replaced. The orphan
pass has no such window in practice (7-day grace).

## Local results (2026-12-04)

See the report to Manager for counts. Commands:
`node tests/sweep_game_photos_fn.test.js`, `node tests/safeupdate_scan.test.js`,
`bash tests/run_v31_sql.sh`, `SAFEUPDATE=1 bash tests/run_v31_sql.sh` (default port 54347).
