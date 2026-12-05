-- =============================================================================
-- TallyIt v31 OPTIONAL - daily pg_cron schedule for the sweep-game-photos Edge Function.
-- Target Supabase project: lezfdnqqfejqyxqwlcfg. Safe to run more than once (unschedules the job by name,
-- then schedules it again: exactly one job named 'sweep-game-photos-daily' afterwards).
-- NEEDS RAND'S OWN WORDS AT SHIP TIME (live cron SQL), separately from the function deploy.
-- Run AFTER: supabase_v31_photo_sweep.sql applied, the function deployed, a dry run and one real run
-- checked (docs/briefs/v31-photo-sweep.md), pg_cron + pg_net enabled (Dashboard > Integrations), and the
-- Vault secret created (name 'sweep_game_photos_secret', SAME value as the function secret
-- SWEEP_GAME_PHOTOS_SECRET). This file holds NO secret: the job reads it from Vault each time it runs,
-- so it never appears in cron.job.command or in cron.job_run_details.
-- Schedule: '30 8 * * *' UTC (pg_cron runs in UTC) = 3:30 AM ET in winter (EST), 4:30 AM ET in summer (EDT).
-- Rollback: supabase_v31_photo_sweep_cron_rollback.sql (unschedules the job; leaves the Vault secret).
-- =============================================================================
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'pg_cron is not enabled (Dashboard > Integrations > Cron)';
  end if;
  if to_regnamespace('net') is null then
    raise exception 'pg_net is not enabled (Dashboard > Database > Extensions > pg_net)';
  end if;
  if not exists (select 1 from vault.decrypted_secrets where name = 'sweep_game_photos_secret') then
    raise exception 'Vault secret sweep_game_photos_secret is missing (create it first, see docs/briefs/v31-photo-sweep.md)';
  end if;
end
$$;

select cron.unschedule(jobid) from cron.job where jobname = 'sweep-game-photos-daily';

select cron.schedule(
  'sweep-game-photos-daily',
  '30 8 * * *',
  $job$
  select net.http_post(
    url := 'https://lezfdnqqfejqyxqwlcfg.supabase.co/functions/v1/sweep-game-photos',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-sweep-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'sweep_game_photos_secret')),
    body := jsonb_build_object('dry_run', false),
    timeout_milliseconds := 120000
  );
  $job$
);
