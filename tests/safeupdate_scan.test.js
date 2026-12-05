// Node test for tests/safeupdate_scan.js. Fails when any SQL function body in the repo's
// supabase_*.sql files runs DELETE/UPDATE without WHERE (pg-safeupdate rejects it under PostgREST).
const assert = require('assert'); const fs = require('fs'); const path = require('path');
const { scan } = require('./safeupdate_scan.js');
let n = 0; const t = (name, fn) => { fn(); n++; };
const wrap = (b) => 'create function f() returns void language plpgsql as $$ begin\n' + b + '\nend $$;';
t('flags unqualified delete', () => assert.strictEqual(scan(wrap('delete from t;')).length, 1));
t('flags unqualified update', () => assert.strictEqual(scan(wrap('update t set a = 1;')).length, 1));
t('flags unqualified temp-table delete with alias update', () => assert.strictEqual(scan(wrap('delete from _tmp;\nupdate public.x y set a = 1;')).length, 2));
t('accepts where / where true / using ... where', () => assert.strictEqual(scan(wrap('delete from t where true;\nupdate t set a = 1 where id = 2;\ndelete from a using b where a.id = b.id;')).length, 0));
t('where only inside a subquery does not count', () => assert.strictEqual(scan(wrap('update t set a = (select 1 where true);')).length, 1));
t('ignores on conflict do update, comments and strings', () => assert.strictEqual(scan(wrap("insert into t values (1) on conflict (id) do update set a = 2;\n-- delete from t;\nselect 'delete from t';")).length, 0));
t('top-level offenders are not in functions', () => { const r = scan('delete from t;'); assert.strictEqual(r.length, 1); assert.strictEqual(r[0].inFunction, false); });
const root = path.join(__dirname, '..');
const files = fs.readdirSync(root).filter((f) => /^supabase_.*\.sql$/.test(f));
const hasFix = files.includes('supabase_v29_1_safeupdate_fix.sql');
let offenders = [];
for (const f of files) for (const r of scan(fs.readFileSync(path.join(root, f), 'utf8'))) if (r.inFunction) offenders.push({ f, ...r });
// supabase_v29_account_deletion.sql is applied history (live) and still carries the broken delete; v29.1 supersedes it.
const known = (o) => hasFix && o.f === 'supabase_v29_account_deletion.sql' && /delete from _v29_games$/.test(o.snippet);
const unexpected = offenders.filter((o) => !known(o));
t('no unqualified DELETE/UPDATE in function bodies (v29 history excepted when v29.1 exists)', () => assert.deepStrictEqual(unexpected, []));
t('v29.1 file itself is clean and redefines _v29_anonymize_user', () => { const s = fs.readFileSync(path.join(root, 'supabase_v29_1_safeupdate_fix.sql'), 'utf8'); assert.strictEqual(scan(s).length, 0); assert.ok(/delete from _v29_games where true;/.test(s)); });
t('v31 photo sweep SQL files (helpers, rollback, cron, cron rollback) are scanned and fully clean', () => {
  const v31 = files.filter((f) => /^supabase_v31_photo_sweep/.test(f));
  if (!v31.length) return; // older trees
  assert.deepStrictEqual(v31.sort(), ['supabase_v31_photo_sweep.sql', 'supabase_v31_photo_sweep_cron.sql', 'supabase_v31_photo_sweep_cron_rollback.sql', 'supabase_v31_photo_sweep_rollback.sql']);
  for (const f of v31) assert.deepStrictEqual(scan(fs.readFileSync(path.join(root, f), 'utf8')), [], f);
  assert.ok(/delete from public\.game_photo_trash where path = any \(p_paths\);/.test(fs.readFileSync(path.join(root, 'supabase_v31_photo_sweep.sql'), 'utf8')));
});
console.log(`safeupdate_scan tests: ${n} passed`);
