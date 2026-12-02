# TallyIt decisions (Rand's)

Source: Score Tracker Manager memory, handed over 2026-11-28. Newest decisions go at the bottom.

- 2026-11-27: Play/landing and login are game-agnostic (dark navy + cyan); game styling only inside each game's Setup/tracker.
- 2026-11-27: Flip 7 looks close to (not identical to) the official Flip 7 app, with official cover art.
- 2026-11-27: Nertz scores round-by-round add/subtract with a highlight for who got Nertz, partners and any number of teams (no Lake +1 / pile -2 rules).
- 2026-11-27: Rummikub: up to 6 players, Points Up (lowest wins) vs Classic +/- toggle, in-scorer tile calculator, no went-out tracker, official cover art.
- 2026-11-27: Carcassonne is a simple final-score tally (no category strip), parchment box, tap-meeple-to-change-color.
- 2026-11-27: Hearts uses Ivory & Crimson Ledger; Oh Hell uses Ivory & Emerald Ledger.
- 2026-11-28: Qwirkle uses Bright Playful Tile Grid with MindWare box art, no bag countdown.
- 2026-11-28: Spoons is simple elimination (tap who missed a spoon each round, last standing wins), no letters, Kitchen Table Linen style. Play tile is realistic option C (fanned silver spoons above four 5s); cartoon vector style rejected.
- 2026-11-28: Transitions are a 280ms fade that paints the destination color first; no autofocus on Request a Game.
- 2026-11-28: Favorites: heart on each Play card, pin to top, both sections A-Z, synced to account.
- 2026-11-28: History detail: tap a past game for the full scorecard. Only the saver can edit; linked players read-only; edited games never re-share; group members read-only.
- 2026-11-28: History list is hybrid: B mini scorecards in each game's palette, A date grouping, C search + multi-select game strip, Filter sheet (date presets/custom, player, group); Delete moves into detail view as owner-only with confirm; Linked comes off the rows.
- 2026-11-28: Every game has identical leave / log-save / delete controls. Every screen clears the iPhone 18 Pro safe area in the Home Screen web app. No blur behind text or controls.
- 2026-11-28: Anti-slop principle: every UI element needs a reason to exist and a reason for where it sits. Personality (official art, game palettes) counts as a reason.
- 2026-11-28: Score Tracker Manager: On read, recompute a 7 Wonders winner only when every player in the top score tie has a numeric coin count; otherwise keep the stored is_winner flags and winner string. Official rule still applies on save and on edit when coin data is complete. Duplicate-name payload match is by seat_order / payload index first.

## Standing release rules
- Check every change on every game and screen at phone, tablet and desktop; iPhone 3x sharpness; no sideways scroll.
- Every release report includes screenshots per device size, a clickable GitHub commit URL and the live link.
- No emojis; official box art.

## Roadmap
Terraforming Mars, Aeon's End, a 3D dice roller + roll distribution, possibly per-user plays in admin.

- 2026-11-28 (Manager call, under Rand's "seat shown as Deleted player" decision): a name-only marker is not a lock. v24 `claim_suggested_participant` and the suggested-claim list match `user_id is null` plus `_v24_name_key(display_name)`, so a living user whose name_key is "deleted player" could relink a deleted seat, and a guest typed as "Deleted player" would be locked by a name-only check. The six contract points:
  1. `game_participants.deleted_at` (`timestamptz` null, default null) is set to `now()` in `_v29_anonymize_user` (and therefore on the dashboard/trigger path) together with `user_id = null` and `display_name = 'Deleted player'`.
  2. `update_game_record` (same v26 signature, grants, `search_path`, jsonb `{ok,...}` errors) cannot change a row with `deleted_at` set: not score, is_winner, seat_order, display_name, or user_id; not relinked by the post-write `user_id is null` + name_key refill; not deleted when the edit omits it. Stored score and is_winner stay. An edit that tries to change a locked seat returns `{ok:false, error:'seat_deleted', message, participant_id}` rather than silently accepting. If the rest of the edit is valid, locked rows stay exactly as stored. Winner validation includes omitted locked seats as stored; a locked seat's name "Deleted player" does not duplicate-count when a living winner already has that name_key.
  3. `claim_suggested_participant`, `suggest_my_unlinked_games`, `create_participant_claim`, `claim_game_participant`, plus `_v24_apply_link`, `_v24_resolve_participant`, `_v24_payload_with_links`, `_v24_participant_apply_link`, `link_game_participant`, and the post-write link refill, skip seats with `deleted_at` set. They do not match on the name "Deleted player".
  4. Guest seats (`user_id` null, `deleted_at` null) stay fully editable and claimable, including a guest whose display_name is exactly "Deleted player". Other seats in a game someone else saved stay editable. Games the deleted user saved stay fully read-only via `created_by` null, as before.
  5. `deleted_at` is exposed on each participant in `_v26_game_json` / `get_game_detail` (`participants[]`, and `players[]` / `members[]` when those are built from participant rows) as an ISO timestamptz or null, not as a name-derived flag.
  6. The name-only marker was dropped for the reason in the opening of this entry.
  Never re-apply `supabase_v24_1_linked_games_sync.sql` on its own after v29 has been applied and any account has been deleted: its one-time self-heal UPDATE could refill `user_id` on a `deleted_at` seat. Normal linear apply of v24.1 before v29 is fine.
- 2026-11-28 (Score Tracker Manager): Lock a deleted-account seat only when game_participants.deleted_at is set. Never lock on the display name 'Deleted player'. Never lock a guest (user_id null, deleted_at null). The client refuses edits to that seat's score, is_winner, and seat_order, plus rename, reassign, relink, and omitting the seat. The stored score and is_winner are kept. Other seats stay editable. The server also enforces the lock, including claims.
- Rand 2026-11-28, build option A, same sheet as Delete game, goodbye matches grey/brass login.
## 2026-11-30 - Full sweep design picks (decided by Rand, in chat 9:35 PM ET)
Context: combined sweep report (QA FINDINGS + UI FINDINGS in /workspace/review-full-sweep/), live main e5a30a4.
- UI-001/QA-002 Catan sheet: A - hide dock and bottom nav while any sheet is open, at every size (as on iPhone).
- UI-004/QA-004 Friends: B - all controls 44px, Save shown only after an edit, Copy as an icon, Refresh removed.
- UI-007/QA-008/QA-020 Undo: B - Undo becomes a 4th dock slot on every game (slot order as in UI's Undo option B mockup). Supersedes the 3-slot dock decision. Spoons keeps one Undo only; Custom has Undo from the start.
- UI-008/QA-007 Bottom nav: B - one shared nav structure skinned per game; buttons >=44px on every game. Carcassonne nav may change to the shared structure; Carcassonne top stays as is.
- UI-009/QA-022 Log sheet: A - two buttons only, Log game and Keep playing.
- UI-012 Score column: A - one 560px column on every score screen including Setup.
- UI-018 Setup Ready to play bar: A - card width, rounded corners.
- UI-019 Desktop Play grid: A - 6 columns.
