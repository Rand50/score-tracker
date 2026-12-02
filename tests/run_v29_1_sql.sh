#!/bin/bash
# Local PG17 harness for v29.1 (safeupdate fix). Never touches live Supabase.
# Mimics PostgREST: scenarios run as a login role "authenticator" with
# ALTER ROLE authenticator SET session_preload_libraries = '<pg-safeupdate>', then SET ROLE authenticated.
#   BEFORE: v29 only  -> the safeupdate scenarios must FAIL (21000), proving the harness reproduces the bug.
#   AFTER : v29 + v29.1 applied 3x (function def and schema identical) -> safeupdate scenarios and the
#           whole v29 scenario file (tests/v29_sql_scenarios.sql) pass with safeupdate loaded.
# Also runs the static scan (tests/safeupdate_scan.js). Exits 1 on any unexpected result.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
SA=$(bash tests/build_safeupdate.sh | tail -1); SA=${SA%.so}
D=/tmp/pgv291; PORT=${PGPORT_V291:-54341}; PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l /tmp/pgv291.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT
PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql supabase_v29_account_deletion.sql"
$PQ -c "create role authenticator login superuser; alter role authenticator set session_preload_libraries = '$SA'" postgres
AQ="psql -h /tmp -p $PORT -U authenticator -v ON_ERROR_STOP=1 -q"
mkdb() { # $1 name, $2 = before|after
  $PQ -c "create database $1" postgres
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null; fi
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
  if [ "$2" = after ]; then
    $PQ -d $1 -f supabase_v29_1_safeupdate_fix.sql >/dev/null 2>&1 || { echo "v29.1 apply #1 failed"; exit 1; }
    H1=$($PQ -d $1 -tAc "select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) from pg_proc p where pronamespace='public'::regnamespace")
    for i in 2 3; do $PQ -d $1 -f supabase_v29_1_safeupdate_fix.sql >/dev/null 2>&1 || { echo "v29.1 apply #$i failed"; exit 1; }; done
    H3=$($PQ -d $1 -tAc "select md5(string_agg(pg_get_functiondef(p.oid), '' order by p.oid::regprocedure::text)) from pg_proc p where pronamespace='public'::regnamespace")
    [ "$H1" = "$H3" ] && echo "v29.1 applied 3x: function definitions identical" || { echo "FAIL: v29.1 not idempotent"; exit 1; }
  fi
}
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0
echo "--- static scan"
node tests/safeupdate_scan.test.js || TF=1
echo "--- BEFORE fix (v29 only, safeupdate loaded): must fail"
mkdb sa_before before
$AQ -d sa_before -f tests/v29_1_safeupdate_scenarios.sql > /tmp/sa_before.txt 2>&1 || true
grep -E "FAIL: |ERROR" /tmp/sa_before.txt | head -3 || true
if grep -q "DELETE requires a WHERE clause" /tmp/sa_before.txt && ! grep -q "PASS: prepare under safeupdate" /tmp/sa_before.txt; then echo "before-fix: reproduced 21000 (expected) $(count /tmp/sa_before.txt)"; else echo "FAIL: before-fix run did not reproduce the bug"; TF=1; fi
echo "--- AFTER fix (v29 + v29.1 x3, safeupdate loaded)"
mkdb sa_after after
$AQ -d sa_after -f tests/v29_1_safeupdate_scenarios.sql > /tmp/sa_after.txt 2>&1 || { tail -5 /tmp/sa_after.txt; TF=1; }
grep -E "FAIL: " /tmp/sa_after.txt || true
echo "v29.1 scenarios: $(count /tmp/sa_after.txt)"; [ "$(grep -cE 'FAIL: ' /tmp/sa_after.txt)" = 0 ] || TF=1
mkdb sa_v29 after
$AQ -d sa_v29 -f tests/v29_sql_scenarios.sql > /tmp/sa_v29.txt 2>&1 || { tail -8 /tmp/sa_v29.txt; TF=1; }
grep -E "FAIL: " /tmp/sa_v29.txt || true
echo "v29 scenarios under safeupdate: $(count /tmp/sa_v29.txt)"; [ "$(grep -cE 'FAIL: ' /tmp/sa_v29.txt)" = 0 ] || TF=1
echo "--- BEFORE fix, v29 scenarios under safeupdate (informational)"
mkdb sa_before2 before
$AQ -d sa_before2 -f tests/v29_sql_scenarios.sql > /tmp/sa_v29_before.txt 2>&1 || true
echo "v29 scenarios, no fix, safeupdate: $(count /tmp/sa_v29_before.txt) first error: $(grep -m1 ERROR /tmp/sa_v29_before.txt)"
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
