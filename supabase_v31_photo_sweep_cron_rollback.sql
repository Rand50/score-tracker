-- =============================================================================
-- TallyIt v31 OPTIONAL cron rollback - unschedules 'sweep-game-photos-daily'. Safe to run more than once
-- (no job -> no-op). Leaves the Vault secret and the extensions alone. To also drop the Vault secret
-- (only when the sweep is being retired), run by hand:
--   delete from vault.secrets where name = 'sweep_game_photos_secret';
-- =============================================================================
select cron.unschedule(jobid) from cron.job where jobname = 'sweep-game-photos-daily';
