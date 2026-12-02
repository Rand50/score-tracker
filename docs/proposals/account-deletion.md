# Self-serve account deletion (scope)

Status: Rand chose Option A on 2026-11-28 at 6:47 PM CT (delete right away, no grace period or email, groups go to the longest-standing member, admin protected). Built on branch `backend/v29-account-deletion` as `supabase_v29_account_deletion.sql` (stacks on v28 `supabase_v28_pgcrypto_search_path.sql`; v27 is the test-account file), `supabase/functions/delete-account/`, `v3/account_deletion.js`; UI brief `docs/briefs/account-deletion-ui.md`. The body below was written when this work was numbered v27, then v28; read those file names as v29, and the RPC as `delete_my_account_prepare`. Nothing applied to live Supabase; not pushed.

Date: 2026-11-28 (America/Chicago).
Base: `Rand50/score-tracker` `main` @ `1539ae3` (v26.2 sources).
Owner if built later: Score Tracker Backend (SQL, adapter, Edge Function, tests). UI owns the profile button and confirm sheet. Only Release & QA applies SQL or deploys.

Rand's request, via Manager: people need to be able to delete their accounts. This document gives 2–3 options, a recommendation, a numbered idempotent migration plan, and the UI pieces UI would need. **Wait for Rand's pick before any build.**

---

## 1. Why a naive delete is unsafe

`public.profiles.id` and `public.score_history.user_id` both reference `auth.users(id) ON DELETE CASCADE`. Deleting the Auth user therefore deletes the profile. Two other FKs then do the wrong thing if we stop there:

| Table.column | Nullability | On delete today | If we just delete the Auth user |
| --- | --- | --- | --- |
| `games.created_by` | **NOT NULL** | **CASCADE** | Every game they saved is deleted, including ones friends are linked into. Participants, links, and claim tokens on those games go with it (`ON DELETE CASCADE` from `games`). |
| `groups.created_by` | **NOT NULL** | **CASCADE** | The whole group is deleted, other members are removed, and `games.group_id` is set null. |

Account deletion must run a **prepare** step that anonymizes or reassigns those rows *before* the Auth user is removed. Do not `DELETE FROM auth.users` (or `auth.admin.deleteUser`) against live data until that prepare path is tested.

---

## 2. Current schema inventory

Inspected, in apply order: `supabase_social_migration.sql`, `supabase_v20_features_migration.sql`, `supabase_v22_migration.sql`, `supabase_v24_player_linking.sql`, `supabase_v24_1_linked_games_sync.sql`, `supabase_v25_admin_drilldown.sql` (no new tables), `supabase_v26_favorites_game_edit.sql`.

There is **no** `notifications` table. Built-request alerts are columns on `game_requests` (`dismissed_at` in v22). There is **no** Storage bucket or `avatar_url` column. Avatars in the Friends UI are initials from `display_name`. A later avatar bucket should be cleaned under `avatars/{user_id}*` if one is added; there is nothing to delete today.

### 2.1 Tables that reference `auth.users` or `profiles`

| Table | Column | References | On delete | What deletion should do |
| --- | --- | --- | --- | --- |
| `profiles` | `id` | `auth.users` | CASCADE | Goes away with the Auth user. Holds `display_name`, `email`, `friend_code` (PII). No self-delete RLS policy today (select / insert / update only). |
| `score_history` | `user_id` (PK) | `auth.users` | CASCADE | Legacy per-user blob. Delete with the account (unused for shared History). |
| `user_favorites` | `user_id` | `auth.users` | CASCADE | Delete with the account. |
| `friendships` | `requester_id`, `addressee_id` | `profiles` | CASCADE | Friend and pending rows disappear. Correct. |
| `groups` | `created_by` | `profiles` | **CASCADE** (NOT NULL) | **Must transfer or delete the group first.** |
| `group_members` | `user_id` | `profiles` | CASCADE | Membership row disappears after transfer/delete. |
| `games` | `created_by` | `profiles` | **CASCADE** (NOT NULL) | **Must change this FK** (see §4) and decide keep vs delete per game. |
| `games` | `group_id` | `groups` | SET NULL | Fine if a solo group is removed. |
| `games` | `edited_by` | `profiles` | SET NULL | Fine. `edited_at` can stay as a timestamp. |
| `game_participants` | `user_id` | `profiles` | SET NULL | Row and scores survive; **`display_name` is not rewritten** — prepare must set it to `Deleted player`. |
| `game_participant_links` | `user_id` | `profiles` | CASCADE | Link rows go away (desired, so v24.1 cannot re-attach them). |
| `game_participant_links` | `linked_by` | `profiles` | SET NULL | Fine. |
| `participant_claims` | `created_by` | `profiles` | CASCADE | Tokens they issued disappear. |
| `participant_claims` | `claimed_by` | `profiles` | SET NULL | Fine. |
| `game_requests` | `requester_id` | `auth.users` | SET NULL | Fine, but **`requester_email` is PII** and must be nulled in prepare. |
| `game_play_events` | `user_id` | `auth.users` | SET NULL | Keep the rows for admin play totals; identity is already dropped. |
| `community_variations` | `author_id` | `auth.users` | SET NULL | Keep the variation (others may use it). **`author_name` is PII** and must be anonymized. |

`games.payload` is jsonb and is not covered by FKs. It can hold `players[].user_id` / `userId`, `players[].name`, and the same fields on `players[].members[]`. v24 already has `public._v24_payload_strip_user(payload, user_id)` to drop ids; deletion must also rename that person's display name in the payload to `Deleted player`. `winner` is a text label (sometimes a team name or a comma-joined tie). Only rewrite it when it exactly equals the departing user's `display_name`. Do not try to parse team labels.

Unique index `idx_games_creator_client_key` on `games (created_by, client_game_id)` still works if `created_by` becomes nullable: PostgreSQL unique indexes treat NULLs as distinct.

`can_view_game` is creator, linked participant, or group member. After a creator is removed and `created_by` is null, remaining linked players and group members can still read the record. `update_game_record` stays creator-only, so a game with no living creator becomes read-only. That matches the current "only the saver can edit" decision (DECISIONS.md, 2026-11-28).

### 2.2 Auth surface today

Sign-in is Google OAuth or email magic link (`auth.html`). There is no password. `is_admin()` is a JWT email check for the project owner; a self-delete path must refuse that account so the project is not locked out. Profile editing lives on the Friends screen (`#soc-display-name`, friend code, avatar initials). Sign out is in the header menu and calls `sb.auth.signOut()`; `onAuthSignedOut` in `v3/engine.js` clears in-memory state but **does not** remove `gst_cache` or most other `gst_*` / `tallyit_*` keys.

---

## 3. Options

### Option A — Immediate anonymize, then delete the Auth user (recommended)

After a typed confirmation and a recent sign-in check, a server path:

1. Exports are available first (optional download, not a blocker).
2. **Games the user created that no other account is in** (no other non-null `game_participants.user_id`, and not needed as a group-shared record once the user is gone): delete the game. Cascades remove participants, links, and claims.
3. **Games the user created that other accounts are in, and games they only participated in:** keep the scorecard. Set their participant `user_id` to null and `display_name` to `Deleted player`. Strip and rename them in `payload`. Delete their `game_participant_links` rows. If they were the creator, set `games.created_by` to null (after the FK change below) so the row is not cascaded away. The game becomes read-only.
4. **Groups:** if another member exists, transfer `groups.created_by` and an `owner` role to the earliest remaining member (stable: `joined_at`, then `user_id`). Remove the departing member. If they are the only member, delete the group (`games.group_id` becomes null).
5. Clear remaining PII that FKs will not rewrite: `game_requests.requester_email`, `community_variations.author_name` (set to `Deleted player` when `author_id` is this user). Friendships, favorites, and `score_history` can cascade.
6. Delete the Auth user (and the profile with it). Sign the client out and wipe local caches.

**Pros.** Friends keep shared history and scores. Groups they co-owned survive. Matches GDPR "erase personal data, keep non-identifying records others rely on." Apple/Google in-app deletion is satisfied in one step. Least surprising for a score-tracking app.

**Cons.** Needs a migration to make `games.created_by` nullable and `ON DELETE SET NULL`. Shared scorecards will show `Deleted player` in that seat. No undo after confirm.

**Not recommended under this option:** transferring *game* ownership to another participant. It changes who can edit, can collide with ` (created_by, client_game_id) `, and surprises the new owner. Frozen read-only is enough. Do transfer *group* ownership, or the group itself is destroyed.

### Option B — Delete everything they created; anonymize only other people's games

Same confirmation and Auth deletion, but every `games` row with `created_by = them` is deleted, even if friends are linked into it. Participation in other people's games is still anonymized as in A. Groups still need transfer-or-delete because of the CASCADE FK.

**Pros.** Slightly less SQL (no `created_by` nullability change if we delete those games first). The departing user leaves no record they saved.

**Cons.** Destroys friends' History for games this person logged. That fights the v24 linking and v26 "linked players can open the full scorecard" work. Harder to explain in a confirm sheet. **Do not pick this unless Rand explicitly wants created games gone.**

### Option C — 30-day soft delete, then Option A

On confirm: immediately hide PII (name / email / friend code), disable sign-in or show only a reactivation path, leave the Auth user in place, set `profiles.deleted_at` and `profiles.purge_at`. A scheduled Edge Function runs Option A after 30 days (or on "delete now"). A magic-link or Google sign-in before `purge_at` can cancel.

**Pros.** Accidental deletes are recoverable. Apple allows a delay if the period is disclosed in the confirm UI.

**Cons.** Two-phase state, a cron job, login/reactivation UX, and admin stats must exclude soft-deleted profiles. More to test and operate than this app needs today. Can be added later on top of A (A is the hard-delete core either way).

---

## 4. Recommendation

**Ship Option A.** Offer a JSON export on the confirm sheet. Do not add a grace period in the first version. Disclose in the sheet that shared scorecards stay, with their name replaced by "Deleted player," and that the action cannot be undone.

### 4.1 How to remove the Auth user

Two approaches:

1. **Edge Function + service role (recommended).** A `delete-account` function verifies the caller's JWT (the user can only delete themselves), rejects the admin account, checks recent authentication and the `DELETE` confirmation string, calls a `SECURITY DEFINER` RPC that performs the public-schema prepare, then calls `auth.admin.deleteUser(user.id)`. This is the supported Auth Admin API: it removes identities, sessions, and refresh tokens cleanly. The service role key stays in Edge Function secrets, never in the client, repo, or chat.

2. **`SECURITY DEFINER` RPC that `DELETE`s from `auth.users`.** A function created in the SQL editor is usually owned by `postgres` and *may* be able to delete from `auth.users` today. It is not the documented API, privileges have been tightened across Supabase versions, and identity/session cleanup is easier to get wrong. If this path is ever used, Release & QA must prove `DELETE` on `auth.users` in a **transaction that is rolled back**, and the function must be self-only, with `SET search_path = public`, no dynamic SQL, and `REVOKE ALL FROM public` plus `GRANT EXECUTE` to `authenticated` only.

**Recommend (1).** The RPC still owns all public-schema writes so the Edge Function stays thin. If Edge Functions are not enabled on the project when this is built, fall back to (2) only after a dry-run proves the privilege, and revisit if a later Supabase change removes it.

The client must not hold the service role key. A logged-in user calling an RPC is enough to start the flow; the Edge Function uses the user's access token to identify them.

### 4.2 Confirmation UX

- Button in the Friends profile card (that is today's "settings": display name and friend code) and a matching item under **Sign out** in the header menu. Not on Play, not in a mid-game sheet.
- Confirm sheet explains, in plain language: this signs them out and removes their account; friends will still see games they were in, with this seat labeled "Deleted player"; groups they owned move to another member when one exists; this cannot be undone. Offer **Download my data** (JSON) and **Cancel**.
- To proceed they must type `DELETE` (exact, case-sensitive).
- **Re-auth / recent sign-in, not a second email.** There is no password. If the session's JWT `iat` is older than 15 minutes, return `reauth_required` and have the UI send them through Google or a magic link, then back to the same sheet. That meets Apple's "the user meant this" bar without a slow confirm-email loop. A separate "click the link in your email" step is optional later, not required for v1.
- Block `is_admin()` with a clear error. Do not provide an in-app way to delete the admin account.
- After success: `signOut()`, wipe local keys (§7), show a short "Your account has been deleted" state, land on the login screen.

### 4.3 Store / privacy expectations (brief)

- **App Store (5.1.1(v)):** if an app lets people create an account, account deletion must be available *in the app*, not only a web form or email to the developer. Option A with an in-app button and confirm sheet satisfies this.
- **Google Play:** an in-app path (or a clearly linked web resource) that deletes personal data; retained data must be disclosed. The confirm sheet's "Deleted player / scores kept" sentence is that disclosure.
- **GDPR-ish:** right to erasure. Anonymized seats in other people's games are no longer personal data if name, email, friend code, and user ids are gone. Aggregate `game_play_events` with `user_id` already null are fine. Right to portability is why the export button should exist, even though this is a small app. Aim to complete deletion in the same request, not "we'll get to it in 30 days," unless Option C is chosen.

---

## 5. Numbered idempotent migration plan

Do not write or apply this until Rand picks an option. The plan below is for **Option A**.

### 5.1 File and order

- New file: `supabase_v27_account_deletion.sql`
- Header must state: what it adds, that it runs **after** `supabase_v26_favorites_game_edit.sql`, that it is safe to run more than once, and rollback notes.
- Local harness: follow `tests/run_v26_sql.sh` → new `tests/run_v27_sql.sh` (PG17, `tests/supabase_auth_stub.sql`, every prior `supabase_*.sql` in TEAM.md order, the new file **three times**, then `tests/v27_sql_scenarios.sql`).
- JS adapter: `v3/v27_account_backend.js` as `window.TallyItV27Account`, never throws, missing-migration latch (same 42P01 / 42883 / 42703 / PGRST202 / PGRST205 / "does not exist" / "could not find the table/function" rules as v26; do not latch on "schema cache"; re-probe after ~30s; return `{ok:false, unavailable:true}`).
- Edge Function (separate from the SQL file, still Backend-owned): `delete-account` (name TBD with UI), service role only on the server.

Apply order (unchanged prior files, then this one):

1. `supabase_social_migration.sql`
2. `supabase_v20_features_migration.sql`
3. `supabase_v22_migration.sql`
4. `supabase_v24_player_linking.sql`
5. `supabase_v24_1_linked_games_sync.sql`
6. `supabase_v25_admin_drilldown.sql`
7. `supabase_v26_favorites_game_edit.sql`
8. `supabase_v27_account_deletion.sql`

### 5.2 Schema and functions (all idempotent)

1. **Relax `games.created_by`.** `ALTER COLUMN created_by DROP NOT NULL` (guarded). Drop the existing FK and recreate it as `references public.profiles(id) ON DELETE SET NULL`. Keep `idx_games_creator_client_key`. This is the load-bearing change; without it, Auth deletion wipes shared games.
2. **Helper** `public._v27_payload_anonymize(payload, user_id, old_display_name)` — strip `user_id` / `userId` for that person (reuse the v24 strip idea) and replace matching `name` / `display_name` fields, including team members, with `Deleted player`.
3. **`export_my_account()`** — `SECURITY DEFINER`, `SET search_path = public`, self only (`auth.uid()`). Returns jsonb `{ok, exported_at, profile, favorites, friendships, groups, games, game_requests, community_variations}` with only the caller's rows (games they created or are linked into). No other user's email. `REVOKE ALL FROM public; GRANT EXECUTE TO authenticated` (and to `anon` only if we want a stable `not_signed_in` shape; prefer authenticated + adapter handling of no session).
4. **`prepare_account_deletion(p_confirmation text)`** — `SECURITY DEFINER`, same lock-down. Checks, in order: signed in; not admin; JWT `iat` within 15 minutes (else `{ok:false, error:'reauth_required', message}`); `p_confirmation` is exactly `DELETE` (else `invalid_confirmation`); then runs the Option A prepare in one transaction (advisory lock on the user id). Returns `{ok:true, deleted_games, anonymized_games, transferred_groups, deleted_groups}` or `{ok:false, error, message}`. Prefer returned errors over `RAISE`, except a hard `forbidden` for admin if we want 42501 consistency with v25 — recommendation: **return** `{ok:false, error:'forbidden'}` so the adapter never sees a thrown 42501 as "migration missing."
5. **Do not** put `DELETE FROM auth.users` in this RPC if we use the Edge Function. If the fallback SQL path is approved, a second function `delete_my_account(p_confirmation text)` may call prepare and then delete `auth.users` where `id = auth.uid()`, still self-only.
6. Grants, RLS unchanged except the FK change. No new broad table grants. Clients do not write these tables directly for deletion.

Suggested adapter API (coordinate names with UI before anyone hard-codes them):

```text
TallyItV27Account.exportMyAccount()
  -> {ok:true, data} | {ok:false, error, message, unavailable?}

TallyItV27Account.deleteMyAccount({ confirmation: 'DELETE' })
  -> {ok:true} | {ok:false, error:'not_signed_in'|'reauth_required'|'invalid_confirmation'|'forbidden'|'unavailable'|..., message}
```

`deleteMyAccount` calls the Edge Function (or the single RPC if that fallback is chosen). It never throws.

### 5.3 Dry-run plan (Release & QA only, after a ship brief)

1. Credentials from the environment only. Never print, commit, or paste tokens.
2. Inspect the SQL. Record before counts: `profiles`, `games`, `game_participants`, `game_participant_links`, `participant_claims`, `friendships`, `groups`, `group_members`, `user_favorites`, `score_history`, `game_requests`, `game_play_events`, `community_variations`, plus `auth.users` count if a privileged readout is available.
3. Confirm current `games.created_by` and `groups.created_by` nullability and `confdeltype` (should be `c` / CASCADE before apply).
4. `BEGIN;` apply the file; verify the FK is now `SET NULL` and nullable, functions exist, grants are tight; run verification queries; `ROLLBACK;`. Confirm the dry run left no objects or count changes.
5. Apply in a transaction and commit only if verification inside that transaction looks right. Re-check counts (migration itself should not change row counts — it is schema + functions only).
6. Smoke: `export_my_account` / `prepare_account_deletion` as anon or no JWT → `not_signed_in`; as a non-admin test user **do not** run prepare against a real friend's games until a dedicated test account is used; admin JWT → `forbidden`. A second apply of the file must not fail or duplicate objects.
7. The first live *user* deletion should be the QA test account, after frontend ships, not a real player's account.

### 5.4 Rollback notes

- **Safe to drop:** the new functions and the Edge Function; the JS adapter if the feature is reverted.
- **FK revert is conditional:** restoring `games.created_by` to `NOT NULL` and `ON DELETE CASCADE` is only possible if no row has `created_by IS NULL`. After any Option A deletion of a creator who left shared games behind, that revert is blocked until those rows are assigned a tombstone or deleted. Put this warning in the SQL header.
- **Cannot undo:** Auth users already deleted, anonymized display names, nulled emails, deleted solo games, or cascade-removed friendships. There is no rollback for a completed deletion.

### 5.5 Tests to write

SQL scenarios (`tests/v27_sql_scenarios.sql`), local PG17 with the auth stub:

- File applies three times; objects stable.
- Unsigned / missing JWT / anon → `not_signed_in`.
- Wrong confirmation → `invalid_confirmation`; data unchanged.
- Stale JWT `iat` → `reauth_required`; data unchanged.
- Look-alike user cannot prepare another user's id (there is no `p_user_id` argument).
- Admin email → `forbidden`; data unchanged.
- **Shared game they created, another user linked in:** game remains; their seat is `Deleted player` with `user_id` null; payload ids/names cleaned; their link row gone; `created_by` null; the other participant still has access via `get_game_detail`; `update_game_record` as that participant is `forbidden`.
- **Game only they (and maybe guests) are in:** game deleted.
- **Game someone else created, they are linked:** game remains under the original creator; their seat anonymized; scores kept.
- **Team / Nertz payload:** member `user_id` stripped and member name replaced; team label left alone unless it exactly equals their display name.
- **Group with another member:** `created_by` and an `owner` role transferred; departing member gone; group remains.
- **Solo group:** group deleted; `games.group_id` null.
- Friendships gone both directions; favorites and `score_history` gone.
- `game_requests.requester_id` and `requester_email` nulled; request row kept.
- `community_variations.author_id` nulled, `author_name` set to `Deleted player`, variation kept.
- `game_play_events.user_id` nulled, row kept.
- `games.edited_by` nulled when it was them.
- After profile/Auth delete (stub can delete from `auth.users`), leftover `games.created_by` is null, not missing rows (regression for the old CASCADE).
- A second prepare after success is `not_signed_in` (user is gone) or a no-op if only prepare ran.

JS adapter (`tests/v27_account_backend.test.js`):

- Never throws.
- Unmigrated / missing RPC → `{ok:false, unavailable:true}`; does not latch on "schema cache"; re-probes after 30s.
- Maps `reauth_required`, `invalid_confirmation`, `forbidden`, `not_signed_in`.
- Guest / no session does not call the Edge Function.

Do not run these against live Supabase.

---

## 6. UI pieces (for Score Tracker UI, after Rand picks)

- **Entry:** "Delete account" button on the Friends profile card (under display name / friend code) and an item in the header menu under Sign out. Destructive styling, not a primary button. Hidden when signed out and when `unavailable` is true (or shown disabled with "Not available yet" if UI prefers).
- **Confirm sheet:** title, consequence copy from §4.2, required `DELETE` field, "Download my data," Cancel, "Delete forever." Disable the destructive button until the field matches. No emoji.
- **Reauth:** if the adapter returns `reauth_required`, keep the sheet, prompt Google or magic link, resume after a fresh session.
- **Admin:** if `forbidden` because they are admin, say this account cannot be deleted in-app.
- **Success:** call existing `signOut()`, then **also** clear local caches (§7), show a brief confirmation, land on the login view (`auth.html` / signed-out shell).
- **Failure:** keep the sheet, show `message`, do not sign out, do not clear storage.
- **Export:** download a JSON file (`tallyit-account-export.json`) from `exportMyAccount()`. If export fails, still allow deletion; do not block on it.
- Device sweep later: iPhone 402×874 @3x, iPad, 1440 desktop; safe-area; no sideways scroll.

Scoring does not need a new contract for deletion. Existing `canEditRecord` already treats a missing `created_by` as a local-only/editable record — UI must treat a *shared* record with `created_by: null` as **read-only**, not as a local draft. Call that out when wiring History detail.

---

## 7. Local cache keys to clear after a successful delete

Sign-out today does not wipe these. After delete, remove at least:

| Key / prefix | Where | Why |
| --- | --- | --- |
| `gst_cache` | `v3/engine.js` | Cached players and History for the signed-in user. |
| `gst_active` | `v3/engine.js`, `v3/multi_session.js` | In-progress game. |
| `gst_social_v1_*` | `v3/social_auth.js` | Per-uid local friends/groups fallback. |
| `gst_pending_add_friend_v1` | `v3/social_auth.js`, `auth.html` | Also in sessionStorage. |
| `gst_v20_game_requests` | `v3/v20_backend.js`, `v3/v22_backend.js` | Local request queue. |
| `gst_v20_play_events` | `v3/v20_backend.js` | Local play events. |
| `gst_v22_community_variations` | `v3/v22_backend.js` | Local variations. |
| `gst_v24_pending_claim` | `v3/v24_backend.js` | Also in sessionStorage. |
| `gst_v24_dismissed_suggestions` | `v3/v24_backend.js` | |
| `gst_v26_guest_favorites` | `v3/v26_backend.js` | Guest list; clear so it is not merged into a later account. |
| `gst_v26_guest_merged_*` | `v3/v26_backend.js` | Per-user merge flags. |
| `tallyit_active_sessions_v1` | `v3/multi_session.js` | Open game sessions. |
| `tallyit_focused_session_id_v1` | `v3/multi_session.js` | |
| `tallyit_spoons_active` | `v3/spoons_scoring.js` | In-progress Spoons game. |

Safer implementation: also iterate `localStorage` and `sessionStorage` and remove every key that starts with `gst_`. Leave `tallyit_house_rules_v1` (device house-rule preferences, not account PII) unless product wants a full wipe.

---

## 8. Open questions for Rand

1. Confirm **Option A** (recommended) vs B vs C.
2. Confirm **no grace period** and **no extra confirm email** in v1 (type `DELETE` + recent sign-in only).
3. Confirm **group ownership transfer** to the earliest remaining member (vs delete the group whenever the creator leaves).
4. Confirm the admin account stays undeletable in-app.

No build until those are answered.


## Follow-up (2026-11-28): lock deleted seats with `deleted_at`

The Option A display name `'Deleted player'` is a label only. v24 claim and suggest paths match `user_id is null` plus `_v24_name_key(display_name)`, so a living user whose name_key is `deleted player` could relink a deleted seat, and a guest typed as `'Deleted player'` would be blocked by a name-only check.

`_v29_anonymize_user` now also sets `game_participants.deleted_at = now()` (nullable timestamptz, default null). Claim, suggest, link, payload-link, and `update_game_record` skip or refuse rows with `deleted_at` set. An edit that tries to change a locked seat returns `{ok:false, error:'seat_deleted', message, participant_id}`; omitting the seat leaves it stored. Guest seats with `deleted_at` null stay editable and claimable even when the display name is `'Deleted player'`. `get_game_detail` exposes `deleted_at` as ISO timestamptz or null (not a name-derived flag). See `docs/DECISIONS.md`.
