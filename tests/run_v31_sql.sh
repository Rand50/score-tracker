#!/bin/bash
# Local PG17 harness for v31 (game-photos sweep helpers + optional cron). Never touches live Supabase.
#   A: v30 + v30.1 (live today)        -> schema fingerprint FPa
#   B: A + v31 applied 3x              -> fingerprint identical across the 3 applies; vs A only the four
#                                         sweep_photos_* functions are added (nothing changed or removed)
#   S: tests/v31_photo_sweep_scenarios.sql on B (as postgres, or under SAFEUPDATE=1 as login role
#      authenticator with pg-safeupdate preloaded, then SET ROLE service_role/anon/authenticated)
#   C: B + rollback (applied 2x)       -> fingerprint == FPa (exact prior schema)
#   D: C + v31 again                   -> fingerprint == B's (round trip)
#   E: optional cron file with local pg_cron/pg_net/Vault stand-ins (tests/v31_cron_stub.sql): refuses without
#      the Vault secret; applied 3x -> exactly one job, '30 8 * * *', no secret literal in the command; the
#      command posts dry_run:false with the Vault secret in x-sweep-secret; cron rollback 2x -> no job
#   F: static safeupdate scan of the v31 SQL files
# Env: PGDATA_V31 (/tmp/pgv31), PGPORT_V31 (54347), OUT_V31 (/tmp). Exits 1 on any unexpected result.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=${PGDATA_V31:-/tmp/pgv31}; PORT=${PGPORT_V31:-54347}; O=${OUT_V31:-/tmp}; mkdir -p $O
PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l $O/pgv31.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT
PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql supabase_v29_account_deletion.sql supabase_v29_1_safeupdate_fix.sql supabase_v30_game_notes.sql supabase_v30_1_feed_own_posts.sql"
SU=postgres
if [ "${SAFEUPDATE:-0}" = 1 ]; then
  SA=${SAFEUPDATE_SO:-$(bash tests/build_safeupdate.sh | tail -1)}; SA=${SA%.so}
  [ -f "$SA.so" ] || { echo "safeupdate library not found: $SA.so"; exit 1; }
  $PQ -c "create role authenticator login superuser; alter role authenticator set session_preload_libraries = '$SA'" postgres
  SU=authenticator; echo "safeupdate: scenarios run as login role authenticator with pg-safeupdate preloaded"
fi
LST="select 'f:'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||md5(pg_get_functiondef(p.oid))||coalesce(array_to_string(p.proacl,','),'')||p.prosecdef::text||coalesce(array_to_string(p.proconfig,','),'') x from pg_proc p where p.pronamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'p:'||schemaname||'.'||tablename||'.'||policyname||':'||md5(coalesce(qual,'')||coalesce(with_check,'')) from pg_policies
  union all select 'c:'||conrelid::regclass||'.'||conname from pg_constraint where connamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'i:'||indexrelid::regclass::text from pg_index i join pg_class c on c.oid=i.indrelid where c.relnamespace='public'::regnamespace
  union all select 't:'||tgname||':'||tgrelid::regclass||':'||md5(pg_get_triggerdef(t.oid)) from pg_trigger t where not tgisinternal
  union all select 'b:'||id||':'||public||':'||coalesce(file_size_limit,0) from storage.buckets
  union all select 'g:'||c.relname||':'||coalesce(array_to_string(c.relacl,','),'') from pg_class c where c.relnamespace='public'::regnamespace and c.relkind in ('r','v')
  union all select 'k:'||table_name||'.'||column_name||':'||data_type from information_schema.columns where table_schema='public'"
FP="select md5(string_agg(x, '|' order by x)) from ($LST) s"
mkdb() {
  $PQ -c "create database $1" postgres
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null; fi
  $PQ -d $1 -f tests/supabase_storage_stub.sql >/dev/null
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
}
ap() { $PQ -d $1 -f $2 >/dev/null 2>$O/v31_err.txt || { cat $O/v31_err.txt; echo "apply $2 failed in $1"; exit 1; }; }
fp() { $PQ -d $1 -tAc "$FP"; }
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0
mkdb a; FPa=$(fp a)
mkdb b; ap b supabase_v31_photo_sweep.sql; FPb1=$(fp b); ap b supabase_v31_photo_sweep.sql; FPb2=$(fp b); ap b supabase_v31_photo_sweep.sql; FPb3=$(fp b)
[ "$FPb1" = "$FPb2" ] && [ "$FPb2" = "$FPb3" ] && echo "B: v31 applied 3x, schema fingerprint identical" || { echo "FAIL: v31 not idempotent"; TF=1; }
$PQ -d a -tAc "$LST" | sort > $O/v31_a.txt; $PQ -d b -tAc "$LST" | sort > $O/v31_b.txt
CH=$(diff $O/v31_a.txt $O/v31_b.txt | grep -E '^[<>]' | sed -E 's/^([<>]) ([a-z]):([^:(]*).*/\1 \2:\3/' | sort -u | tr '\n' ' ')
EXP="> f:sweep_photos_forget_trash > f:sweep_photos_list_orphans > f:sweep_photos_list_trash > f:sweep_photos_referenced "
[ "$CH" = "$EXP" ] && echo "B: scope check: v31 only adds the four sweep_photos_* functions" || { echo "FAIL: unexpected schema change: $CH"; TF=1; }
psql -h /tmp -p $PORT -U $SU -d b -v ON_ERROR_STOP=1 -f tests/v31_photo_sweep_scenarios.sql > $O/v31_sql_out.txt 2>&1 || { tail -20 $O/v31_sql_out.txt; echo "v31 scenarios aborted"; TF=1; }
grep -E "FAIL: " $O/v31_sql_out.txt || true
echo "S: v31 scenarios ($SU): $(count $O/v31_sql_out.txt)"
[ "$(grep -cE '^FAIL: ' $O/v31_sql_out.txt)" = 0 ] && [ "$(grep -cE '^PASS: ' $O/v31_sql_out.txt)" -eq 38 ] || TF=1
mkdb c; ap c supabase_v31_photo_sweep.sql; ap c supabase_v31_photo_sweep_rollback.sql; ap c supabase_v31_photo_sweep_rollback.sql
[ "$(fp c)" = "$FPa" ] && echo "C: after rollback (x2) schema fingerprint identical to v30 + v30.1" || { echo "FAIL: rollback does not restore the prior schema"; TF=1; }
ap c supabase_v31_photo_sweep.sql
[ "$(fp c)" = "$FPb3" ] && echo "D: v31 -> rollback -> v31 round trip identical" || { echo "FAIL: round trip differs"; TF=1; }
# E: optional cron file
$PQ -c "create database e" postgres; ap e tests/v31_cron_stub.sql
if $PQ -d e -f supabase_v31_photo_sweep_cron.sql >/dev/null 2>$O/v31_cron_err.txt; then echo "FAIL: cron file ran without the Vault secret"; TF=1
else grep -q 'sweep_game_photos_secret is missing' $O/v31_cron_err.txt && echo "E: cron file refuses to schedule without the Vault secret" || { cat $O/v31_cron_err.txt; TF=1; }; fi
$PQ -d e -c "insert into vault.secrets (name, secret) values ('sweep_game_photos_secret', 'local-test-only-' || md5(random()::text))"
for i in 1 2 3; do ap e supabase_v31_photo_sweep_cron.sql; done
J=$($PQ -d e -tAc "select count(*)||':'||max(schedule)||':'||bool_and(command like '%vault.decrypted_secrets%' and command not like '%local-test-only-%') from cron.job where jobname='sweep-game-photos-daily'")
[ "$J" = "1:30 8 * * *:true" ] && echo "E: cron applied 3x -> exactly one job '30 8 * * *', secret read from Vault at run time" || { echo "FAIL: cron job state $J"; TF=1; }
$PQ -d e -c "do \$x\$ begin execute (select command from cron.job where jobname='sweep-game-photos-daily'); end \$x\$"
C=$($PQ -d e -tAc "select count(*)||':'||bool_and(c.url='https://lezfdnqqfejqyxqwlcfg.supabase.co/functions/v1/sweep-game-photos' and c.body='{\"dry_run\": false}'::jsonb and c.headers->>'x-sweep-secret' = s.secret and c.timeout_milliseconds=120000) from net.calls c, vault.secrets s where s.name='sweep_game_photos_secret'")
[ "$C" = "1:true" ] && echo "E: the scheduled command posts {dry_run:false} with the Vault secret in x-sweep-secret" || { echo "FAIL: scheduled command call $C"; TF=1; }
ap e supabase_v31_photo_sweep_cron_rollback.sql; ap e supabase_v31_photo_sweep_cron_rollback.sql
[ "$($PQ -d e -tAc "select count(*) from cron.job")" = 0 ] && echo "E: cron rollback (x2) leaves no job" || { echo "FAIL: cron rollback"; TF=1; }
node tests/safeupdate_scan.js supabase_v31_photo_sweep.sql supabase_v31_photo_sweep_rollback.sql supabase_v31_photo_sweep_cron.sql supabase_v31_photo_sweep_cron_rollback.sql | sed 's/^/F: /' || TF=1
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
