#!/bin/bash
# Local PG17 harness for v30 game notes + photos. Never touches live Supabase.
#  1. v30 scenarios: auth stub + storage stub + every prior migration (social..v29), v30 applied three times,
#     then a schema fingerprint check that the 2nd and 3rd applies change nothing.
#  2. Regression: v24..v29 scenario files re-run in fresh databases with v29 only vs v29 + v30;
#     outputs must be identical.
# Prints "PASS=n FAIL=n" per suite and a TOTAL line; exits 1 on any FAIL.
# Env: PGDATA_V30 (default /tmp/pgv30), PGPORT_V30 (54336), OUT_V30 (output dir, default /tmp).
#  SAFEUPDATE=1: mimic PostgREST. A login role "authenticator" gets
#    session_preload_libraries = pg-safeupdate (SAFEUPDATE_SO, else tests/build_safeupdate.sh) and
#    every scenario file runs as that role (the files SET ROLE authenticated where policies matter),
#    so any DELETE/UPDATE without WHERE fails with 21000 as it does live.
#  supabase_v30_1_feed_own_posts.sql (Feed shows own posts) is applied 3x after v30 when present in the tree.
#  supabase_v29_1_safeupdate_fix.sql is applied after v29 when present in the tree (it is required
#    for the v29 scenarios to pass under safeupdate).
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=${PGDATA_V30:-/tmp/pgv30}; PORT=${PGPORT_V30:-54336}; O=${OUT_V30:-/tmp}; mkdir -p $O
PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l $O/pgv30.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT

PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql supabase_v29_account_deletion.sql"
[ -f supabase_v29_1_safeupdate_fix.sql ] && PRIOR="$PRIOR supabase_v29_1_safeupdate_fix.sql"
SU=postgres
if [ "${SAFEUPDATE:-0}" = 1 ]; then
  SA=${SAFEUPDATE_SO:-$(bash tests/build_safeupdate.sh | tail -1)}; SA=${SA%.so}
  [ -f "$SA.so" ] || { echo "safeupdate library not found: $SA.so"; exit 1; }
  $PQ -c "create role authenticator login superuser; alter role authenticator set session_preload_libraries = '$SA'" postgres
  SU=authenticator
  echo "safeupdate: scenarios run as login role authenticator with pg-safeupdate preloaded"
fi

FP="select md5(string_agg(x, '|' order by x)) from (
  select 'f:'||p.proname||':'||md5(pg_get_functiondef(p.oid))||coalesce(array_to_string(p.proacl,','),'') x from pg_proc p where p.pronamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'p:'||schemaname||'.'||tablename||'.'||policyname||':'||md5(coalesce(qual,'')||coalesce(with_check,'')) from pg_policies
  union all select 'c:'||conrelid::regclass||'.'||conname from pg_constraint where connamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'i:'||indexrelid::regclass::text from pg_index i join pg_class c on c.oid=i.indrelid where c.relnamespace='public'::regnamespace
  union all select 't:'||tgname||':'||tgrelid::regclass from pg_trigger where not tgisinternal
  union all select 'b:'||id||':'||public||':'||coalesce(file_size_limit,0) from storage.buckets) s"

mkdb() { # $1 db name, $2 = v29|v30
  $PQ -c "create database $1" postgres
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then
    $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else
    grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null
  fi
  $PQ -d $1 -f tests/supabase_storage_stub.sql >/dev/null
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
  if [ "$2" = v30 ]; then
    for i in 1 2 3; do
      $PQ -d $1 -f supabase_v30_game_notes.sql >/dev/null 2>$O/v30_apply_err.txt || { cat $O/v30_apply_err.txt; echo "v30 apply #$i failed in $1"; exit 1; }
      eval "FP$i=\$($PQ -d $1 -tAc \"\$FP\")"
    done
    [ "$FP1" = "$FP2" ] && [ "$FP2" = "$FP3" ] || { echo "FAIL: v30 re-apply changed the schema in $1"; exit 1; }
    # v30.1 (Friends Feed shows own posts) replaces list_feed_games only; applied 3x when present in the tree.
    if [ -f supabase_v30_1_feed_own_posts.sql ]; then
      for i in 1 2 3; do
        $PQ -d $1 -f supabase_v30_1_feed_own_posts.sql >/dev/null 2>$O/v30_1_apply_err.txt || { cat $O/v30_1_apply_err.txt; echo "v30.1 apply #$i failed in $1"; exit 1; }
        eval "GP$i=\$($PQ -d $1 -tAc \"\$FP\")"
      done
      [ "$GP1" = "$GP2" ] && [ "$GP2" = "$GP3" ] || { echo "FAIL: v30.1 re-apply changed the schema in $1"; exit 1; }
    fi
  fi
}
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
TF=0
echo "--- v30 scenarios (v30 applied 3x, schema fingerprint identical)"
mkdb v30 v30
echo "v30 idempotent: 3 applies, fingerprint $FP3"
psql -h /tmp -p $PORT -U $SU -d v30 -v ON_ERROR_STOP=1 -f tests/v30_sql_scenarios.sql > $O/v30_sql_out.txt 2>&1 || { tail -20 $O/v30_sql_out.txt; echo "v30 scenarios aborted"; TF=1; }
grep -E "FAIL: " $O/v30_sql_out.txt || true
echo "v30: $(count $O/v30_sql_out.txt)"
[ "$(grep -cE 'FAIL: ' $O/v30_sql_out.txt)" = 0 ] || TF=1

# Extra v30 scenario files (e.g. tests/v30_friend_games_scenarios.sql), each in a fresh database.
for xf in tests/v30_*_scenarios.sql; do
  [ -f "$xf" ] && [ "$xf" != tests/v30_sql_scenarios.sql ] || continue
  xn=$(basename "$xf" _scenarios.sql)
  mkdb x_$xn v30
  psql -h /tmp -p $PORT -U $SU -d x_$xn -v ON_ERROR_STOP=1 -f "$xf" > $O/${xn}_out.txt 2>&1 || { tail -20 $O/${xn}_out.txt; echo "$xn aborted"; TF=1; }
  grep -E "FAIL: " $O/${xn}_out.txt || true
  echo "$xn: $(count $O/${xn}_out.txt)"
  [ "$(grep -cE 'FAIL: ' $O/${xn}_out.txt)" = 0 ] || TF=1
done

for s in v24 v25 v26 v27 v28 v29; do
  [ -f tests/${s}_sql_scenarios.sql ] || continue
  for mode in v29 v30; do
    db=reg_${s}_$mode; mkdb $db $mode
    psql -h /tmp -p $PORT -U $SU -d $db -v ON_ERROR_STOP=1 -f tests/${s}_sql_scenarios.sql > $O/v30${db}.txt 2>&1 || echo "$s ($mode) aborted"
  done
  if diff -q <(grep -vE "^(SET|RESET|$)" $O/v30reg_${s}_v29.txt) <(grep -vE "^(SET|RESET|$)" $O/v30reg_${s}_v30.txt) >/dev/null; then same=identical; else same=DIFFERENT; TF=1; fi
  echo "$s: without v30 $(count $O/v30reg_${s}_v29.txt) | with v30 $(count $O/v30reg_${s}_v30.txt) | output $same"
  [ "$(grep -cE 'FAIL: ' $O/v30reg_${s}_v30.txt)" = 0 ] || TF=1
done
if [ -f $O/v30reg_v24_v30.txt ]; then
  if grep -q 'T5b same token on reshare=t' $O/v30reg_v24_v30.txt && grep -q 'T7 claim ok=t' $O/v30reg_v24_v30.txt; then
    echo "v24 claims: ok"
  else
    echo "FAIL: v24 claim assertions missing after v30"; TF=1
  fi
fi
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
