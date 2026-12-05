-- =============================================================================
-- TallyIt v31 rollback - removes the game-photos sweep helpers (supabase_v31_photo_sweep.sql).
-- Safe to run more than once. Restores the exact v30 + v30.1 schema (tests/run_v31_sql.sh checks the
-- fingerprint). Run AFTER unscheduling the cron job (supabase_v31_photo_sweep_cron_rollback.sql) and
-- undeploying the sweep-game-photos Edge Function, or the function will start returning 502 rpc errors.
-- Touches no data. Storage objects the sweep already removed cannot be restored.
-- =============================================================================
drop function if exists public.sweep_photos_list_trash(int, text);
drop function if exists public.sweep_photos_list_orphans(int, text, int);
drop function if exists public.sweep_photos_referenced(text[]);
drop function if exists public.sweep_photos_forget_trash(text[]);
