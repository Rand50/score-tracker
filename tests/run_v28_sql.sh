#!/bin/bash
# Local PG17 harness for v28 account deletion. Never touches live Supabase.
#  1. v28 scenarios: stub + every prior migration (social..v27), v28 applied three times.
#  2. Regression: the v24 / v25 / v26 / v27 scenario files re-run in fresh databases that also have v28.
# Prints "PASS=n FAIL=n" per suite and a TOTAL line; exits 1 on any FAIL.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=/tmp/pgv28; PORT=${PGPORT_V28:-54334}; PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l /tmp/pgv28.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT

PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql"

mkdb() { # $1 db name, $2 = through|v28
  $PQ -c "create database $1" postgres
  # roles are cluster-wide: create them once, then apply the rest of the stub per database
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then
    $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else
    grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null
  fi
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
  if [ "$2" = v28 ]; then for i in 1 2 3; do $PQ -d $1 -f supabase_v28_account_deletion.sql >/dev/null 2>&1 || { echo "v28 apply #$i failed in $1"; exit 1; }; done; fi
  # Stub installs pgcrypto in schema extensions (Supabase layout). Apply v29 so
  # create_participant_claim works in v24 regression regardless of $2.
  if [ -f supabase_v29_pgcrypto_search_path.sql ]; then
    $PQ -d $1 -f supabase_v29_pgcrypto_search_path.sql >/dev/null 2>&1 || { echo "v29 apply failed in $1"; exit 1; }
  fi
}
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0
echo "--- v28 scenarios (v28 applied 3x)"
mkdb v28 v28
psql -h /tmp -p $PORT -U postgres -d v28 -v ON_ERROR_STOP=1 -f tests/v28_sql_scenarios.sql > /tmp/v28_sql_out.txt 2>&1 || { tail -20 /tmp/v28_sql_out.txt; echo "v28 scenarios aborted"; TF=1; }
grep -E "FAIL: " /tmp/v28_sql_out.txt || true
echo "v28: $(count /tmp/v28_sql_out.txt)"
[ "$(grep -cE 'FAIL: ' /tmp/v28_sql_out.txt)" = 0 ] || TF=1

for s in v24 v25 v26 v27; do
  [ -f tests/${s}_sql_scenarios.sql ] || continue
  for mode in base v28; do
    db=reg_${s}_$mode; mkdb $db $mode
    psql -h /tmp -p $PORT -U postgres -d $db -v ON_ERROR_STOP=1 -f tests/${s}_sql_scenarios.sql > /tmp/${db}.txt 2>&1 || echo "$s ($mode) aborted"
  done
  # v24 prints "Tn ..." result lines instead of PASS/FAIL: compare outputs line for line
  if diff -q <(grep -vE "^(SET|RESET|$)" /tmp/reg_${s}_base.txt) <(grep -vE "^(SET|RESET|$)" /tmp/reg_${s}_v28.txt) >/dev/null; then same=identical; else same=DIFFERENT; TF=1; fi
  echo "$s: without v28 $(count /tmp/reg_${s}_base.txt) | with v28 $(count /tmp/reg_${s}_v28.txt) | output $same"
  [ "$(grep -cE 'FAIL: ' /tmp/reg_${s}_v28.txt)" = 0 ] || TF=1
done
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
