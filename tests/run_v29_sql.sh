#!/bin/bash
# Local PG17 harness for v29 account deletion. Never touches live Supabase.
#  1. v29 scenarios: stub + every prior migration (social..v28 pgcrypto), v29 applied three times.
#  2. Regression: the v24 / v25 / v26 / v27 / v28 scenario files re-run in fresh databases
#     that also have v29, and are compared to a run without v29 (both include v28 pgcrypto).
# Prints "PASS=n FAIL=n" per suite and a TOTAL line; exits 1 on any FAIL.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=/tmp/pgv29; PORT=${PGPORT_V29:-54335}; PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l /tmp/pgv29.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT

PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql"

mkdb() { # $1 db name, $2 = through|v29
  $PQ -c "create database $1" postgres
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then
    $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else
    grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null
  fi
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
  if [ "$2" = v29 ]; then for i in 1 2 3; do $PQ -d $1 -f supabase_v29_account_deletion.sql >/dev/null 2>&1 || { echo "v29 apply #$i failed in $1"; exit 1; }; done; fi
}
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0
echo "--- v29 scenarios (v29 applied 3x)"
mkdb v29 v29
psql -h /tmp -p $PORT -U postgres -d v29 -v ON_ERROR_STOP=1 -f tests/v29_sql_scenarios.sql > /tmp/v29_sql_out.txt 2>&1 || { tail -20 /tmp/v29_sql_out.txt; echo "v29 scenarios aborted"; TF=1; }
grep -E "FAIL: " /tmp/v29_sql_out.txt || true
echo "v29: $(count /tmp/v29_sql_out.txt)"
[ "$(grep -cE 'FAIL: ' /tmp/v29_sql_out.txt)" = 0 ] || TF=1

for s in v24 v25 v26 v27 v28; do
  [ -f tests/${s}_sql_scenarios.sql ] || continue
  for mode in base v29; do
    db=reg_${s}_$mode; mkdb $db $mode
    psql -h /tmp -p $PORT -U postgres -d $db -v ON_ERROR_STOP=1 -f tests/${s}_sql_scenarios.sql > /tmp/${db}.txt 2>&1 || echo "$s ($mode) aborted"
  done
  if diff -q <(grep -vE "^(SET|RESET|$)" /tmp/reg_${s}_base.txt) <(grep -vE "^(SET|RESET|$)" /tmp/reg_${s}_v29.txt) >/dev/null; then same=identical; else same=DIFFERENT; TF=1; fi
  echo "$s: without v29 $(count /tmp/reg_${s}_base.txt) | with v29 $(count /tmp/reg_${s}_v29.txt) | output $same"
  [ "$(grep -cE 'FAIL: ' /tmp/reg_${s}_v29.txt)" = 0 ] || TF=1
done
if [ -f /tmp/reg_v24_v29.txt ]; then
  if grep -q 'T5b same token on reshare=t' /tmp/reg_v24_v29.txt && grep -q 'T7 claim ok=t' /tmp/reg_v24_v29.txt; then
    echo "v24 claims: ok"
  else
    echo "FAIL: v24 claim assertions missing after v29"; tail -20 /tmp/reg_v24_v29.txt; TF=1
  fi
fi
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
