#!/bin/bash
# Local PG17 EXPLAIN for list_feed_games at 200 friends x 500 posts. Never touches live Supabase.
# Usage: tests/run_v30_feed_bench.sh > EXPLAIN.txt
# V301=0 benches v30's list_feed_games; by default supabase_v30_1_feed_own_posts.sql (own posts shown) is applied after v30 when present.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=/tmp/pgv30bench; PORT=${PGPORT_V30B:-54337}; PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q -d bench"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical -c shared_buffers=256MB -c shared_preload_libraries=auto_explain" -l /tmp/pgv30bench.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1' EXIT
psql -h /tmp -p $PORT -U postgres -q -c "create database bench" postgres
$PQ -f tests/supabase_auth_stub.sql >/dev/null
$PQ -f tests/supabase_storage_stub.sql >/dev/null
$PQ -c "create publication supabase_realtime" >/dev/null
for f in supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql supabase_v29_account_deletion.sql supabase_v30_game_notes.sql; do
  $PQ -f $f >/dev/null 2>&1
done
if [ "${V301:-1}" = 1 ] && [ -f supabase_v30_1_feed_own_posts.sql ]; then $PQ -f supabase_v30_1_feed_own_posts.sql >/dev/null; echo "== bench applies v30.1" ; else echo "== bench is v30 only"; fi
echo "== PostgreSQL: $($PQ -tAc 'select version()')"
echo "== data"
$PQ -f tests/v30_feed_bench.sql -P format=unaligned -t
U=00000000-0000-0000-0001-000000000000
AUTH="select set_config('request.jwt.claim.sub', '$U', false), set_config('request.jwt.claims', '{\"sub\":\"$U\",\"role\":\"authenticated\"}', false) \\g /dev/null"
echo
echo "== EXPLAIN (ANALYZE, BUFFERS) list_feed_games, page 1 (limit 20), nested statements via auto_explain"
$PQ <<SQL 2>&1 | cat
$AUTH
load 'auto_explain';
set auto_explain.log_min_duration = 1; set auto_explain.log_analyze = on; set auto_explain.log_buffers = on;
set auto_explain.log_nested_statements = on; set client_min_messages = log; set auto_explain.log_timing = on;
explain (analyze, buffers) select public.list_feed_games(null, null, 20);
SQL
echo
echo "== Timing: 50 calls each (ms), page 1 and a deep page (cursor after ~5,000 rows)"
$PQ -tA <<SQL
$AUTH
create temp table t (kind text, ms float8);
do \$\$
declare t0 timestamptz; r jsonb; c jsonb; i int;
begin
  for i in 1..50 loop
    t0 := clock_timestamp(); r := public.list_feed_games(null, null, 20);
    insert into t values ('page1', extract(epoch from clock_timestamp() - t0) * 1000);
  end loop;
  select jsonb_build_object('posted_at', posted_at, 'id', id) into c from public.games where is_posted order by posted_at desc, id desc offset 5000 limit 1;
  for i in 1..50 loop
    t0 := clock_timestamp(); r := public.list_feed_games((c->>'posted_at')::timestamptz, (c->>'id')::uuid, 20);
    insert into t values ('deep', extract(epoch from clock_timestamp() - t0) * 1000);
  end loop;
  for i in 1..50 loop
    t0 := clock_timestamp(); r := public.list_feed_games(null, null, 50);
    insert into t values ('page1_limit50', extract(epoch from clock_timestamp() - t0) * 1000);
  end loop;
end \$\$;
select kind || ': p50=' || round(percentile_cont(0.5) within group (order by ms)::numeric, 1)
       || ' p95=' || round(percentile_cont(0.95) within group (order by ms)::numeric, 1)
       || ' max=' || round(max(ms)::numeric, 1) from t group by kind order by kind;
SQL
