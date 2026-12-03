#!/bin/bash
# Local PG17 harness for v30.1 (Feed shows own posts) idempotency, scope and ROLLBACK. Never touches live Supabase.
# Needs the v30 + v30.1 + rollback files in the tree. The scenario suites themselves run in tests/run_v30_sql.sh.
#   A: v30 only                      -> schema fingerprint FPa, list_feed_games definition md5 DA
#   B: v30 + v30.1 applied 3x        -> fingerprint identical across the 3 applies; vs A only list_feed_games differs
#   C: B + rollback (applied 2x)     -> fingerprint == FPa and definition md5 == DA (exact v30 body);
#                                       tests/rollback_v30_feed_scenarios.sql (the v30 feed tests) passes; the new-rule file fails
#   D: C + v30.1 again               -> fingerprint == B's (round trip)
# SAFEUPDATE=1 runs scenario files as login role "authenticator" with pg-safeupdate preloaded (as in run_v30_sql.sh).
# Env: PGDATA_V301 (/tmp/pgv301), PGPORT_V301 (54338), OUT_V301 (/tmp). Exits 1 on any unexpected result.
set -e
cd "$(dirname "$0")/.."
B=${PGBIN:-/usr/lib/postgresql/17/bin}; [ -x "$B/initdb" ] || B=/tmp/pgdeb/root/usr/lib/postgresql/17/bin
D=${PGDATA_V301:-/tmp/pgv301}; PORT=${PGPORT_V301:-54338}; O=${OUT_V301:-/tmp}; mkdir -p $O
PQ="psql -h /tmp -p $PORT -U postgres -v ON_ERROR_STOP=1 -q"
$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1 || true
rm -rf $D; $B/initdb -D $D -A trust -U postgres >/dev/null
$B/pg_ctl -D $D -o "-p $PORT -k /tmp -c listen_addresses='' -c wal_level=logical" -l $O/pgv301.log -w start >/dev/null
trap '$B/pg_ctl -D $D stop -m immediate >/dev/null 2>&1; echo "[cluster stopped]"' EXIT
PRIOR="supabase_social_migration.sql supabase_v20_features_migration.sql supabase_v22_migration.sql supabase_v24_player_linking.sql supabase_v24_1_linked_games_sync.sql supabase_v25_admin_drilldown.sql supabase_v26_favorites_game_edit.sql supabase_v27_test_account_exclusion.sql supabase_v28_pgcrypto_search_path.sql supabase_v29_account_deletion.sql supabase_v29_1_safeupdate_fix.sql supabase_v30_game_notes.sql"
SU=postgres
if [ "${SAFEUPDATE:-0}" = 1 ]; then
  SA=${SAFEUPDATE_SO:-$(bash tests/build_safeupdate.sh | tail -1)}; SA=${SA%.so}
  $PQ -c "create role authenticator login superuser; alter role authenticator set session_preload_libraries = '$SA'" postgres
  SU=authenticator; echo "safeupdate: scenarios run as authenticator with pg-safeupdate preloaded"
fi
LST="select 'f:'||p.proname||'('||pg_get_function_identity_arguments(p.oid)||'):'||md5(pg_get_functiondef(p.oid))||coalesce(array_to_string(p.proacl,','),'') x from pg_proc p where p.pronamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'p:'||schemaname||'.'||tablename||'.'||policyname||':'||md5(coalesce(qual,'')||coalesce(with_check,'')) from pg_policies
  union all select 'c:'||conrelid::regclass||'.'||conname from pg_constraint where connamespace in ('public'::regnamespace,'storage'::regnamespace)
  union all select 'i:'||indexrelid::regclass::text from pg_index i join pg_class c on c.oid=i.indrelid where c.relnamespace='public'::regnamespace
  union all select 't:'||tgname||':'||tgrelid::regclass||':'||md5(pg_get_triggerdef(t.oid)) from pg_trigger t where not tgisinternal
  union all select 'b:'||id||':'||public||':'||coalesce(file_size_limit,0) from storage.buckets
  union all select 'k:'||table_name||'.'||column_name||':'||data_type from information_schema.columns where table_schema='public'"
FP="select md5(string_agg(x, '|' order by x)) from ($LST) s"
DEF="select md5(pg_get_functiondef('public.list_feed_games(timestamptz,uuid,int)'::regprocedure)||coalesce(array_to_string(p.proacl,','),'')||p.prosecdef::text||coalesce(array_to_string(p.proconfig,','),'')) from pg_proc p where p.oid='public.list_feed_games(timestamptz,uuid,int)'::regprocedure"
mkdb() {
  $PQ -c "create database $1" postgres
  if [ "$($PQ -d $1 -tAc "select count(*) from pg_roles where rolname='anon'")" = 0 ]; then $PQ -d $1 -f tests/supabase_auth_stub.sql >/dev/null
  else grep -v '^create role' tests/supabase_auth_stub.sql | $PQ -d $1 >/dev/null; fi
  $PQ -d $1 -f tests/supabase_storage_stub.sql >/dev/null
  $PQ -d $1 -c "create publication supabase_realtime" >/dev/null
  for f in $PRIOR; do $PQ -d $1 -f $f >/dev/null 2>&1 || { echo "apply $f failed in $1"; exit 1; }; done
}
ap() { $PQ -d $1 -f $2 >/dev/null 2>$O/v301_err.txt || { cat $O/v301_err.txt; echo "apply $2 failed in $1"; exit 1; }; }
fp() { $PQ -d $1 -tAc "$FP"; }
df() { $PQ -d $1 -tAc "$DEF"; }
count() { echo "PASS=$(grep -cE "^(psql:.*NOTICE:  )?PASS: " $1) FAIL=$(grep -cE "^(psql:.*NOTICE:  )?FAIL: " $1)"; }
runsql() { psql -h /tmp -p $PORT -U $SU -d $1 -v ON_ERROR_STOP=1 -f $2 > $3 2>&1 || true; }
TF=0
mkdb a; FPa=$(fp a); DA=$(df a)
mkdb b; ap b supabase_v30_1_feed_own_posts.sql; FPb1=$(fp b); DB1=$(df b); ap b supabase_v30_1_feed_own_posts.sql; ap b supabase_v30_1_feed_own_posts.sql; FPb3=$(fp b); DB3=$(df b)
[ "$FPb1" = "$FPb3" ] && [ "$DB1" = "$DB3" ] && echo "B: v30.1 applied 3x, schema fingerprint and function definition identical" || { echo "FAIL: v30.1 not idempotent"; TF=1; }
[ "$DA" != "$DB1" ] && echo "B: list_feed_games definition changed from v30" || { echo "FAIL: v30.1 did not change list_feed_games"; TF=1; }
$PQ -d a -tAc "$LST" | sort > $O/v301_a.txt; $PQ -d b -tAc "$LST" | sort > $O/v301_b.txt
CH=$(diff $O/v301_a.txt $O/v301_b.txt | grep -E '^[<>]' | sed -E 's/^([<>]) ([a-z]):([^:(]*).*/\1 \2:\3/' | sort -u | tr '\n' ' ')
[ "$CH" = "< f:list_feed_games > f:list_feed_games " ] && echo "B: scope check: the only schema difference from v30 is list_feed_games" || { echo "FAIL: v30.1 changes more than list_feed_games: $CH"; TF=1; }
mkdb c; ap c supabase_v30_1_feed_own_posts.sql; ap c supabase_v30_1_feed_own_posts_rollback.sql; ap c supabase_v30_1_feed_own_posts_rollback.sql
[ "$(fp c)" = "$FPa" ] && [ "$(df c)" = "$DA" ] && echo "C: after rollback (x2) schema fingerprint and list_feed_games definition are identical to v30 only" || { echo "FAIL: rollback does not restore v30"; TF=1; }
mkdb c2; ap c2 supabase_v30_1_feed_own_posts.sql; ap c2 supabase_v30_1_feed_own_posts_rollback.sql
runsql c2 tests/rollback_v30_feed_scenarios.sql $O/v301_rb_old.txt
echo "C: v30 feed tests after rollback: $(count $O/v301_rb_old.txt)"; grep -E "FAIL: " $O/v301_rb_old.txt || true
[ "$(grep -cE '^FAIL: ' $O/v301_rb_old.txt)" = 0 ] && [ "$(grep -cE '^PASS: ' $O/v301_rb_old.txt)" -ge 38 ] || TF=1
mkdb c3; ap c3 supabase_v30_1_feed_own_posts.sql; ap c3 supabase_v30_1_feed_own_posts_rollback.sql
runsql c3 tests/v30_1_feed_own_scenarios.sql $O/v301_rb_new.txt
NF=$(grep -cE '^FAIL: ' $O/v301_rb_new.txt || true)
[ "$NF" -ge 5 ] && echo "C: v30.1 tests against the rolled-back function: $NF fail (the new suite does detect v30 behaviour)" || { echo "FAIL: new suite does not detect the v30 body"; TF=1; }
mkdb d; ap d supabase_v30_1_feed_own_posts.sql; ap d supabase_v30_1_feed_own_posts_rollback.sql; ap d supabase_v30_1_feed_own_posts.sql
[ "$(fp d)" = "$FPb3" ] && echo "D: v30.1 -> rollback -> v30.1 round trip identical to v30.1" || { echo "FAIL: round trip differs"; TF=1; }
[ $TF = 0 ] && echo "TOTAL: OK" || { echo "TOTAL: FAILURES"; exit 1; }
