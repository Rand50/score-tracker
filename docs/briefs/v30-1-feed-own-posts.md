# Brief: v30.1 Feed shows your own posted games (STM-40)

Decision:
  Rand, 2026-12-02 7:54 PM ET (relayed by Manager): "your own posted games show in your Feed". Reverses the v30 call that excluded the viewer's own recorded games.

Rule (list_feed_games):
  posted AND (viewer recorded it OR an accepted friend recorded it OR an accepted friend has a live seat in it). Live seat = `user_id` set and `deleted_at` null. The viewer only sitting in a game still does not qualify it. Own unposted games stay hidden. One row per game.

Change:
  `supabase_v30_1_feed_own_posts.sql` replaces ONE function, `public.list_feed_games(timestamptz, uuid, int)`. Same signature, return type (jsonb), SECURITY DEFINER, `search_path = public`, grants (revoke public/anon, grant authenticated). Adds a third candidate source (the viewer's own posted games, one range on `idx_games_feed_recorder`), drops the "not recorded by the caller" filter on the friend-seat source, and adds `is_mine` per item. No UPDATE/DELETE, no data, no table, index or trigger change. Needs v30 (and v29.1) applied first. v30 is on main (97afad3).
  Breaking: no. Additive key `is_mine`; own games now appear. A client that ignores `is_mine` shows own cards like any other card.

Response (unchanged envelope):
  `{ok:true, games:[item...], next_cursor:{posted_at, id} | null}` or `{ok:false, error:'not_signed_in'|'invalid_input', message}`. Params: `p_before_posted_at timestamptz`, `p_before_id uuid` (both from `next_cursor`; id without posted_at is invalid_input), `p_limit int` default 20, clamped 1..50. Order `posted_at desc, id desc`, keyset strictly before the cursor.
  Item = the v30 item plus `is_mine` (JSON boolean, always present). For `is_mine` true: `recorder_is_friend` false, `via_friend_name` null. For everyone else's games the item is byte-identical to v30 plus `is_mine:false`.

Dry-run plan (Release & QA only; Backend never applies it):
  1. Confirm v30 live: `to_regprocedure('public.list_feed_games(timestamptz,uuid,int)')` and `public._v30_feed_item(uuid,uuid)` not null. Save `md5(pg_get_functiondef('public.list_feed_games(timestamptz,uuid,int)'::regprocedure))` and counts of games / game_participants / friendships.
  2. `BEGIN; \i supabase_v30_1_feed_own_posts.sql;` check the definition contains `is_mine`; `has_function_privilege('anon', ..., 'execute')` false, `authenticated` true; counts unchanged; `ROLLBACK`; md5 equals step 1.
  3. Apply in a transaction, COMMIT; apply once more (definition md5 identical).
  4. Prove it through PostgREST as the QA account (the SQL console does not load safeupdate): `rpc/list_feed_games {"p_limit":5}` -> ok, every item has `is_mine`; the QA account's own posted games show with `is_mine:true`; an own unposted game is absent; page 2 via `next_cursor` has no duplicate of page 1.
  Local proof: `SAFEUPDATE=1 tests/run_v30_sql.sh` and `tests/run_v30_sql.sh` (both TOTAL: OK), `tests/run_v30_1_sql.sh` (idempotency, scope = only list_feed_games differs, rollback exact).

Rollback (read-only function, no data, any time):
  Run `supabase_v30_1_feed_own_posts_rollback.sql`. It restores the exact v30 `list_feed_games` body (copied from `supabase_v30_game_notes.sql` section 11): own posts hidden again, no `is_mine`. `tests/run_v30_1_sql.sh` proves the schema fingerprint and the function definition are identical to a v30-only database afterwards, that the original v30 feed tests (`tests/rollback_v30_feed_scenarios.sql`, 38) pass, and that v30.1 -> rollback -> v30.1 round-trips. UI must tolerate a missing `is_mine` if a rollback is ever needed.

Tests:
  `tests/v30_1_feed_own_scenarios.sql` (new, 33): own posted shown with `is_mine`, own unposted hidden, friend / non-friend / pending / declined / group-only / deleted-seat cases, own + friend seat appears once, paging (limit 1/7/20/50 identical, strict order), re-post, unfriend, field-level equality with v30 items, grants. `tests/v30_feed_scenarios.sql`: only the checks that encoded the exclude-own rule changed (oracle, E1, E3 count 66 -> 67, M1 text). Bench: `tests/run_v30_feed_bench.sh` (V301=0 for the v30 baseline).
