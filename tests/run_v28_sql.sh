#!/bin/bash
# Local PG17 harness for v28 pgcrypto search_path. Never touches live Supabase.
# The auth stub installs pgcrypto in schema extensions (mirroring Supabase), so
# create_participant_claim fails until v28 is applied.
#  1. Pre-fix: stub + social..v27, assert the live bug reproduces.
#  2. v28 scenarios: same stack, v28 applied three times.
#     If supabase_v29_account_deletion.sql is present (stacked branch), it is
#     applied after v28 so this harness stays green on top of account deletion.
#  3. Regression: v24 / v25 / v26 / v27 scenario files with v28 applied
#     (and v29 if present).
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
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then
    $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else
    grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null
  fi
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
  if [ "$2" = v28 ]; then
    for i in 1 2 3; do $PQ -d $1 -f supabase_v28_pgcrypto_search_path.sql >/dev/null 2>&1 || { echo "v28 apply #$i failed in $1"; exit 1; }; done
    if [ -f supabase_v29_account_deletion.sql ]; then
      $PQ -d $1 -f supabase_v29_account_deletion.sql >/dev/null 2>&1 || { echo "v29 apply failed in $1"; exit 1; }
    fi
  fi
}
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0

echo "--- pre-v28: create_participant_claim must fail (pgcrypto in extensions, search_path=public)"
mkdb v28_pre through
psql -h /tmp -p $PORT -U postgres -d v28_pre -v ON_ERROR_STOP=1 -f tests/v28_pre_fix.sql > /tmp/v28_pre_out.txt 2>&1 || { tail -30 /tmp/v28_pre_out.txt; echo "pre-v28 scenarios aborted"; TF=1; }
grep -E "FAIL: " /tmp/v28_pre_out.txt || true
echo "pre-v28: $(count /tmp/v28_pre_out.txt)"
[ "$(grep -cE 'FAIL: ' /tmp/v28_pre_out.txt)" = 0 ] || TF=1
grep -q "PASS: pre-v28 claim fails with gen_random_bytes does not exist" /tmp/v28_pre_out.txt || { echo "FAIL: did not reproduce gen_random_bytes error"; TF=1; }

echo "--- v28 scenarios (v28 applied 3x)"
mkdb v28 v28
psql -h /tmp -p $PORT -U postgres -d v28 -v ON_ERROR_STOP=1 -f tests/v28_sql_scenarios.sql > /tmp/v28_sql_out.txt 2>&1 || { tail -30 /tmp/v28_sql_out.txt; echo "v28 scenarios aborted"; TF=1; }
grep -E "FAIL: " /tmp/v28_sql_out.txt || true
echo "v28: $(count /tmp/v28_sql_out.txt)"
[ "$(grep -cE 'FAIL: ' /tmp/v28_sql_out.txt)" = 0 ] || TF=1

for s in v24 v25 v26 v27; do
  [ -f tests/${s}_sql_scenarios.sql ] || continue
  db=reg_${s}_v28; mkdb $db v28
  psql -h /tmp -p $PORT -U postgres -d $db -v ON_ERROR_STOP=1 -f tests/${s}_sql_scenarios.sql > /tmp/${db}.txt 2>&1 || { echo "$s (with v28) aborted"; tail -20 /tmp/${db}.txt; TF=1; }
  echo "$s with v28: $(count /tmp/${db}.txt)"
  [ "$(grep -cE 'FAIL: ' /tmp/${db}.txt)" = 0 ] || TF=1
done
if [ -f /tmp/reg_v24_v28.txt ]; then
  if grep -q 'T5b same token on reshare=t' /tmp/reg_v24_v28.txt && grep -q 'T7 claim ok=t' /tmp/reg_v24_v28.txt; then
    echo "v24 claims: ok"
  else
    echo "FAIL: v24 claim assertions missing after v28"; tail -20 /tmp/reg_v24_v28.txt; TF=1
  fi
fi

[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
