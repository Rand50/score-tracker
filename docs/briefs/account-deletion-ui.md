# Brief: account deletion UI (v29)

Goal:
  A signed-in player can delete their TallyIt account from inside the app, download their data first, and land on a goodbye screen. Shared games stay in friends' History with their seat shown as "Deleted player".
  The backend also sets `game_participants.deleted_at` on that seat (a living user or guest named "Deleted player" is not locked and cannot relink a deleted seat). UI can read `deleted_at` on `get_game_detail` participants; do not treat the display name as the lock.

Context links:
  - Decisions (Rand, 2026-11-28 6:47 PM CT): Option A; delete right away (no grace period, no confirmation email); groups go to their longest-standing remaining member; the admin account cannot be deleted in the app. Manager to log these in `docs/DECISIONS.md`.
  - Proposal: `docs/proposals/account-deletion.md`
  - Backend: `supabase_v29_account_deletion.sql` (v29; v28 on main is the claim-link fix / pgcrypto, apply it first), Edge Function `supabase/functions/delete-account/`, adapter `v3/account_deletion.js` (`window.TallyItAccount`).
  - Base (corrected 2026-11-30): `scoring/deleted-seat-lock` @ `312693a` (2 ahead of `backend/account-deletion-main` @ `848bf25`: v29 SQL, `TallyItAccount`, Scoring's client seat lock), with `main` merged in (`74a0c19` v26.3, then `4bd5340` v26.3 + History). Do not use the stale `backend/account-deletion` @ `82df092`.
  - Design: option A (Rand, 2026-11-28; "Build option A for account deletion"). Mockups: `/workspace/mockups/account_deletion/A/` + README. The sheet reuses the "Delete this game?" sheet (`v262-del-card`): same material, radius, 46px buttons, Cancel left / Delete right.

Owner:
  Score Tracker UI.

Files the owner may change:
  `v3/friends_qr_markup.html` (profile card), `v3/shell.html` (header menu item, sheet markup, script include for `v3/account_deletion.js`), a new `v3/account_deletion_ui.js` + `v3/account_deletion.css`, `v3/build.py` (inject the new files), `v3/v26_history_detail.js` + its CSS (visual seat lock, read-only deleted-creator games, Link players lock). Do not edit `v3/account_deletion.js` (Backend) or `v3/engine.js` (send Manager a snippet if a hook is needed).

Contracts (all calls resolve, never throw):
  - `TallyItAccount.canDeleteAccount()` -> `{ok, allowed, reason?:'admin'|'not_signed_in'}`. Call when the profile card or header menu opens.
  - `TallyItAccount.downloadMyData()` -> `{ok, filename}` (saves `tallyit-export-YYYY-MM-DD.json`) or `{ok:false, error, message}`. `exportMyData()` returns the JSON if UI wants to show a summary.
  - `TallyItAccount.deleteAccount({confirm:'DELETE'})` -> `{ok:true, signedOut, cleared}` or `{ok:false, error, message, prepared?, unavailable?}`.
    On success the adapter has already signed out and cleared `gst_*`, active-session, Spoons and Supabase auth keys (house rules stay). It fires `tallyit:account-deleted` on `window`.
  - Errors: `invalid_confirmation`, `not_signed_in`, `reauth_required`, `forbidden` (admin), `prepare_failed` (nothing deleted), `delete_failed` with `prepared:true` (data removed, sign-in not yet; retry finishes it), `network`, `server_error`, `unavailable:true` (SQL or function not deployed).
  - A shared History record with `created_by: null` is a deleted player's game. Show it read-only (no Edit, no Delete). Do not treat it like a local-only record (`canEditRecord` treats missing `created_by` as local).

What to build:
  1. Entry points. A "Delete account" button at the bottom of the profile card on Friends (under display name and friend code), plus "Delete account" in the header menu under "Sign out". Destructive text style, not a filled primary button, no emoji. Hidden when signed out. Hidden for the admin (`reason:'admin'`); if the check fails, show it and let the server refuse. If a call returns `unavailable`, show the button disabled with "Not available yet".
  2. Confirm sheet (bottom sheet on phone, centered dialog on iPad/desktop):
     - Title: "Delete your account?"
     - Body, plain words: "This removes your profile, friends, groups you're alone in, favorites and the games only you played. Games you played with other people stay in their History with your scores, shown as 'Deleted player'. Groups you started move to the member who has been in them longest. This can't be undone."
     - "Download my data" secondary button -> `downloadMyData()`, inline result ("Saved tallyit-export-2026-11-28.json" or the error). Optional; never blocks deletion.
     - Text field labelled "Type DELETE to confirm" (no autocorrect or autocapitalize, `autocomplete="off"`). "Delete account" stays disabled until the value is exactly `DELETE`.
     - "Cancel" closes the sheet. While the request runs, disable both buttons and show "Deleting..."
  3. Re-sign-in (`reauth_required`): keep the sheet open with "For your security, sign in again to delete your account." Offer "Continue with Google" (`ScoreAuth.signInWithGoogle()`) and "Email me a sign-in link" (the existing magic-link form in `auth.html`; `ScoreAuth.signInWithEmail` is its submit handler, so prefill the email field rather than calling it directly). Before redirecting, set `sessionStorage['tallyit_resume_delete']='1'`. On return, if the flag is set and the user is signed in, clear the flag and reopen the sheet with a note: "Signed in again. Type DELETE to finish." The person types DELETE again; do not auto-submit. The window is 10 minutes after sign-in.
  4. Success: the adapter has signed out and cleared local data. Show a full-screen goodbye view (game-agnostic; matches today's grey and brass login: obsidian background, brass crest, centered card. The earlier "navy + cyan" wording was stale): "Your account has been deleted." with a short line "Thanks for playing." and a "Back to start" button to the login screen. No game theme classes. Reloading should show the normal login screen.
  5. Error states, inline in the sheet (keep the typed text):
     - `forbidden`: "This account can't be deleted in the app."
     - `prepare_failed` / `server_error` / `network`: "Couldn't delete your account. Nothing was changed. Check your connection and try again."
     - `delete_failed` (`prepared:true`): "Your data was removed, but we couldn't finish. Tap Delete account again." The retry calls the same API.
     - `not_signed_in`: close the sheet and show the login screen.
     - `unavailable`: "Account deletion isn't available yet."

Acceptance tests and screenshots:
  - Mock `TallyItAccount` in `pwtest` for each result above: success -> goodbye screen and signed out; `reauth_required` -> re-sign-in prompt; `forbidden`; `delete_failed`; `unavailable` -> disabled button.
  - Admin (`canDeleteAccount -> reason:'admin'`) sees no button.
  - The Delete button stays disabled for `delete`, `DELETE ` and empty input.
  - Screenshots of the button, the sheet (empty and filled), the re-sign-in state, the error state and the goodbye screen at phone402 (402x874 @3x), iPad (ipadP, ipadL) and desk (1440). No sideways scroll, safe area cleared, no blur behind text or controls.
  - `cd pwtest && node test3.js` still passes.

Output location:
  Branch `ui/v29-account-deletion` (pushed, no PR). Do not push to main and do not deploy. Release & QA ships it as one deletion release after the v29 SQL and the Edge Function are live (this JS selects `game_participants.deleted_at`), after Catan and 7 Wonders.

Priority:
  After v29 backend review. Live order: v28 SQL -> v29 account-deletion SQL -> deploy delete-account -> UI.

Deleted-seat visual lock (added by Manager, 2026-11-28):
  - Use `TallyItRecordTools.canEditSeat(game, seat)` / `isDeletedSeat(seat)`. Lock only when `deleted_at` / `deletedAt` is set, never on the name; a guest named "Deleted player" stays editable.
  - History edit and Link players: a locked seat shows "Account deleted", has no enabled score, name, winner or relink control; other seats stay editable. Link players' guest count leaves the deleted seat out.
  - A shared game with `created_by` null or `can_edit === false` is fully read-only: no Edit, no Delete game, no Link players.
  - Keep Scoring's `stampDeletedAt` on detail load and the `seat_deleted` save handler; the message uses the game's theme.
  - Tests: `pwtest/account_deletion29.js` (`SHOTS=1` writes screenshots to `pwtest/v29acctdel/`).
