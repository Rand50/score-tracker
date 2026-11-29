#!/bin/bash
# Local PG17 harness for v27 (binaries extracted from the Debian deb under /tmp/pgdeb if the system has no server)
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=/tmp/pgv27; PORT=${PGPORT_V27:-54332}; P="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l /tmp/pgv27.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT
$P -c "create database v27" postgres
P="$P -d v27"
$P -f tests/supabase_auth_stub.sql >/dev/null
$P -c "create publication supabase_realtime" >/dev/null   # Supabase has this; the stub does not
for f in supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql; do echo "apply $f"; $P -f $f >/dev/null; done
echo "apply v27 (1st)"; $P -f supabase_v27_test_account_exclusion.sql >/dev/null
echo "apply v27 (2nd, idempotency)"; $P -f supabase_v27_test_account_exclusion.sql >/dev/null
echo "apply v27 (3rd)"; $P -f supabase_v27_test_account_exclusion.sql >/dev/null
if [ -f supabase_v28_pgcrypto_search_path.sql ]; then
  echo "apply v28 (pgcrypto in extensions schema)"
  $P -f supabase_v28_pgcrypto_search_path.sql >/dev/null
fi
if [ -f supabase_v29_account_deletion.sql ]; then
  echo "apply v29 (account deletion)"
  $P -f supabase_v29_account_deletion.sql >/dev/null
fi
echo "--- scenarios"
psql -h /tmp -p $PORT -U postgres -d v27 -v ON_ERROR_STOP=1 -f tests/v27_sql_scenarios.sql 2>&1 | tee /tmp/v27_sql_out.txt
echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " /tmp/v27_sql_out.txt) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " /tmp/v27_sql_out.txt)"
