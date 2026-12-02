# Brief: v29.1 safeupdate fix (account deletion returns 500 prepare_failed on live)

Goal:
  `delete-account` works for a real player on live. Today it returns HTTP 500 `prepare_failed` and deletes nothing.

Root cause:
  PostgREST's authenticator role loads `pg-safeupdate` (live: `authenticator` has `session_preload_libraries = supautils, safeupdate`). safeupdate rejects any DELETE or UPDATE without a WHERE clause (SQLSTATE 21000, "DELETE requires a WHERE clause"), including inside SECURITY DEFINER functions and on temp tables. `public._v29_anonymize_user` ran `delete from _v29_games;` (temp table, line 272 of `supabase_v29_account_deletion.sql`). The Supabase SQL console does not load safeupdate, so console runs and the earlier local tests passed.

Change:
  `supabase_v29_1_safeupdate_fix.sql` (applied after v29; changes no rows or schema) redefines only `_v29_anonymize_user`: `delete from _v29_games where true;`. The rest of the body, SECURITY DEFINER, `search_path = public` and the revoke are identical to v29. Name chosen as v29_1 so it does not collide with `supabase_v30_game_notes.sql` on the unshipped v30 branch.

Audit (tests/safeupdate_scan.js, function bodies only):
  Only offender in every `supabase_*.sql` on main, `backend/v28-readonly-owner` and `backend/v30-game-notes`: `supabase_v29_account_deletion.sql:272` in `_v29_anonymize_user`. v30 SQL has none (its one safeupdate failure was a test statement, fixed on the v30 branch).

Dry-run plan (QA):
  1. SQL checks only, console is fine here but proves nothing about safeupdate: `BEGIN; \i supabase_v29_1_safeupdate_fix.sql;` then `pg_get_functiondef('public._v29_anonymize_user(uuid)'::regprocedure)` contains `delete from _v29_games where true;`, `prosecdef = true`, `proconfig = {search_path=public}`, `has_function_privilege('authenticated', ..., 'execute') = false`; `ROLLBACK`.
  2. Real proof must run as the authenticator role with safeupdate loaded, never in the console. Locally: `tests/run_v29_1_sql.sh` (login role `authenticator` with `session_preload_libraries` = pg-safeupdate, then `SET ROLE authenticated`): before the fix the prepare call fails with 21000, after it passes. On live: the PostgREST call below.
  3. Apply (COMMIT), apply once more (identical).
  4. Backend calls `delete-account` (PostgREST, `{"confirm":"DELETE"}`) as the throwaway user `189c8dec-b3a4-49fa-8706-5ed51ff04062`. Expect 200 ok. QA then verifies: throwaway auth user and profile gone, solo game gone, shared game kept with `created_by` null and a `Deleted player` seat with `deleted_at` set, QA's History shows it read-only with the seat locked.
  Note live role limits: `authenticated` and `authenticator` have `statement_timeout = 8s`, `authenticator` has `lock_timeout = 8s`. `_v29_anonymize_user` scans `games.payload::text` with `position(...)`, fine at current size, worth watching as games grow.

Rollback:
  Re-apply `supabase_v29_account_deletion.sql` from main 590d0ba (restores the original `_v29_anonymize_user`, lines 243-386). That brings back the broken unqualified delete, so deletion fails again with `prepare_failed` and nothing is deleted. Only needed if v29.1 itself misbehaves.

Tests:
  `tests/run_v29_1_sql.sh` (needs `tests/build_safeupdate.sh`, builds pg-safeupdate for PG17), `tests/safeupdate_scan.test.js` (static guard, runs in CI with the other `tests/*.test.js`).
