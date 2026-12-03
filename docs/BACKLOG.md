# TallyIt backlog

Open engineering follow-ups. Manager owns priority; add one line per item with date, owner and source.

- [ ] 2026-12-01 (Backend, from v30 game notes): orphan-photo sweep. Edge Function `sweep-game-photos` (service role, manual or pg_cron) that removes every `public.game_photo_trash` path from the `game-photos` bucket and deletes those rows, plus any `game-photos` object older than 7 days that no `game_notes.photo_path` or `game_notes.thumb_path` references (photos and thumbs are `.webp` or `.jpg`, v30 G1). Covers failed client deletes, replaced photos, deleted games, and dashboard account deletions. Not built yet; until it is, queued objects stay in Storage.
