// Tests for supabase/functions/sweep-game-photos/core.mjs (pure core of the v31 Edge Function).
// An in-memory fake mirrors the v31 RPCs (supabase_v31_photo_sweep.sql) and Storage remove();
// the SQL side is tested for real in tests/v31_photo_sweep_scenarios.sql (tests/run_v31_sql.sh).
const assert = require('assert');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const NOW = Date.parse('2026-12-04T20:00:00Z');
const DAY = 86400 * 1000;
const SECRET = 'S'.repeat(20) + '0123456789abcdef-test';          // test-only value, >= 32 chars
const G1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const G2 = 'aaaaaaaa-0000-4000-8000-000000000002';
let seq = 0;
const p = (g = G1, ext = 'webp') => `${g}/${(++seq).toString(16).padStart(8, '0')}-1111-4111-8111-111111111111.${ext}`;
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (claims) => b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u(claims) + '.sig';

class Fake {
  constructor() { this.objects = new Map(); this.notes = []; this.trash = new Map(); this.calls = []; this.fail = {}; this.hooks = {}; }
  obj(name, ageDays = 30, bytes = 1000) { this.objects.set(name, { created: NOW - ageDays * DAY, bytes }); return name; }
  note(photo, thumb = null) { this.notes.push({ photo, thumb }); }
  queue(name) { this.trash.set(name, { queued: NOW }); return name; }
  isRef(x) { return this.notes.some((n) => n.photo === x || n.thumb === x); }
  deps(extra = {}) {
    const f = this;
    return {
      secret: SECRET,
      listTrash: async (limit, after) => {
        f.calls.push(['listTrash', limit, after]);
        if (f.fail.listTrash) return { data: null, error: { code: 'PGRST' } };
        const rows = [...f.trash.keys()].sort().filter((x) => after === null || x > after).slice(0, limit);
        return { data: { ok: true, items: rows.map((x) => ({ path: x, referenced: f.isRef(x), in_storage: f.objects.has(x), bytes: f.objects.has(x) ? f.objects.get(x).bytes : null })) }, error: null };
      },
      listOrphans: async (limit, after, grace) => {
        f.calls.push(['listOrphans', limit, after, grace]);
        const g = Math.max(grace, 604800);
        const rows = [...f.objects.entries()].filter(([n, o]) => o.created < NOW - g * 1000 && (after === null || n > after) && !f.isRef(n) && !f.trash.has(n))
          .map(([n, o]) => ({ path: n, bytes: o.bytes, created_at: new Date(o.created).toISOString() })).sort((a, b) => (a.path < b.path ? -1 : 1)).slice(0, limit);
        return { data: { ok: true, grace_seconds: g, items: rows }, error: null };
      },
      referenced: async (paths) => {
        f.calls.push(['referenced', paths.slice()]);
        if (f.hooks.beforeRecheck) f.hooks.beforeRecheck(paths);
        if (f.fail.referenced) return { data: null, error: { code: 'X' } };
        return { data: { ok: true, referenced: paths.filter((x) => f.isRef(x)) }, error: null };
      },
      forgetTrash: async (paths) => {
        f.calls.push(['forgetTrash', paths.slice()]);
        let n = 0; for (const x of paths) if (f.trash.delete(x)) n++;
        return { data: { ok: true, deleted: n }, error: null };
      },
      removeObjects: async (paths) => {
        f.calls.push(['removeObjects', paths.slice()]);
        if (f.fail.storage) return { data: null, error: { statusCode: '500', message: 'boom' } };
        const out = []; for (const x of paths) if (f.objects.delete(x)) out.push({ name: x });
        return { data: out, error: null };
      },
      ...extra,
    };
  }
  removed() { return this.calls.filter((c) => c[0] === 'removeObjects').flatMap((c) => c[1]); }
}

(async () => {
  const core = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/sweep-game-photos/core.mjs')).href);
  const { createHandler, runSweep, safeEqual, checkAuth, parseOptions, isPhotoPath, GRACE_SECONDS } = core;
  const tests = [];
  const t = (n, fn) => tests.push([n, fn]);
  const post = (body, headers = { 'x-sweep-secret': SECRET }) => ({ method: 'POST', headers, body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) });
  const run = async (f, body = { dry_run: false }, headers) => createHandler(f.deps())(post(body, headers));

  // ---- auth
  t('unauthorized: no headers -> 401, nothing touched', async () => {
    const f = new Fake(); f.queue(f.obj(p()));
    const r = await createHandler(f.deps())({ method: 'POST', headers: {}, body: '{"dry_run":false}' });
    assert.strictEqual(r.status, 401); assert.deepStrictEqual(r.body, { ok: false, error: 'unauthorized' }); assert.strictEqual(f.calls.length, 0);
  });
  t('unauthorized: anon key / publishable key as Bearer -> 401', async () => {
    const f = new Fake();
    for (const key of [jwt({ role: 'anon', iss: 'supabase' }), 'sb_publishable_xxxxxxxxxxxxxxxx']) {
      const r = await run(f, { dry_run: false }, { authorization: 'Bearer ' + key, apikey: key });
      assert.strictEqual(r.status, 401);
    }
    assert.strictEqual(f.calls.length, 0);
  });
  t('unauthorized: valid-looking user JWT (role authenticated) -> 401; with a wrong secret -> 403', async () => {
    const f = new Fake(); const u = jwt({ sub: 'u1', role: 'authenticated', exp: NOW / 1000 + 3600 });
    assert.strictEqual((await run(f, {}, { authorization: 'Bearer ' + u })).status, 401);
    const r = await run(f, {}, { authorization: 'Bearer ' + u, 'x-sweep-secret': 'wrong-secret' });
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'forbidden'); assert.strictEqual(f.calls.length, 0);
  });
  t('unauthorized: service_role JWT in Authorization alone is not enough -> 401', async () => {
    const f = new Fake();
    assert.strictEqual((await run(f, {}, { authorization: 'Bearer ' + jwt({ role: 'service_role' }) })).status, 401);
    assert.strictEqual(f.calls.length, 0);
  });
  t('wrong secret variants -> 403 (prefix, longer, case, empty-ish)', async () => {
    const f = new Fake();
    for (const s of [SECRET.slice(0, -1), SECRET + 'x', SECRET.toLowerCase(), ' ' + SECRET]) assert.strictEqual((await run(f, {}, { 'x-sweep-secret': s })).status, 403, s);
    assert.strictEqual((await run(f, {}, { 'x-sweep-secret': '' })).status, 401);
    assert.strictEqual(f.calls.length, 0);
  });
  t('header name is case-insensitive; correct secret -> 200', async () => {
    const f = new Fake();
    assert.strictEqual((await run(f, {}, { 'X-Sweep-Secret': SECRET })).status, 200);
  });
  t('misconfigured: secret unset or shorter than 32 -> 500 and nothing touched; Supabase env missing -> 500', async () => {
    const f = new Fake();
    for (const s of [undefined, '', 'short-secret']) {
      const r = await createHandler(f.deps({ secret: s }))(post({}, { 'x-sweep-secret': s || 'x' }));
      assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, 'misconfigured');
    }
    const r = await createHandler(f.deps({ misconfigured: true }))(post({}));
    assert.strictEqual(r.status, 500); assert.strictEqual(f.calls.length, 0);
  });
  t('GET/OPTIONS -> 405, no CORS headers', async () => {
    const f = new Fake();
    for (const m of ['GET', 'OPTIONS', 'DELETE']) {
      const r = await createHandler(f.deps())({ method: m, headers: { 'x-sweep-secret': SECRET } });
      assert.strictEqual(r.status, 405); assert.ok(!('Access-Control-Allow-Origin' in r.headers));
    }
  });
  t('bad JSON -> 400; array body -> 400', async () => {
    const f = new Fake();
    assert.strictEqual((await run(f, '{nope')).status, 400);
    assert.strictEqual((await run(f, '[1]')).status, 400);
    assert.strictEqual(f.calls.length, 0);
  });
  t('safeEqual / checkAuth', async () => {
    assert.ok(safeEqual('abc', 'abc')); assert.ok(!safeEqual('abc', 'abd')); assert.ok(!safeEqual('abc', 'abcd')); assert.ok(!safeEqual('', 'a')); assert.ok(safeEqual('', ''));
    assert.ok(!safeEqual('é', 'e')); assert.strictEqual(checkAuth({ headers: { 'x-sweep-secret': SECRET } }, SECRET), null);
  });

  // ---- options
  t('dry_run defaults to true; only boolean false runs for real; batch options clamp', async () => {
    assert.strictEqual(parseOptions({}).dryRun, true); assert.strictEqual(parseOptions({ dry_run: 'false' }).dryRun, true);
    assert.strictEqual(parseOptions({ dry_run: 0 }).dryRun, true); assert.strictEqual(parseOptions({ dry_run: false }).dryRun, false);
    assert.deepStrictEqual(parseOptions({}), { dryRun: true, batchSize: 100, maxBatches: 10 });
    assert.deepStrictEqual(parseOptions({ batch_size: 5000, max_batches: 0 }), { dryRun: true, batchSize: 1000, maxBatches: 1 });
    assert.deepStrictEqual(parseOptions({ batch_size: -3, max_batches: 'x' }), { dryRun: true, batchSize: 1, maxBatches: 10 });
    const f = new Fake(); f.queue(f.obj(p()));
    const r = await createHandler(f.deps())(post(undefined));
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.dry_run, true); assert.strictEqual(f.removed().length, 0); assert.strictEqual(f.trash.size, 1);
  });

  // ---- sweep behaviour
  t('referenced vs orphaned (old objects): only the unreferenced one goes', async () => {
    const f = new Fake(); const ph = f.obj(p()); const th = f.obj(p()); const orphan = f.obj(p()); f.note(ph, th);
    const r = await run(f);
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(f.removed(), [orphan]);
    assert.ok(f.objects.has(ph) && f.objects.has(th) && !f.objects.has(orphan));
    assert.strictEqual(r.body.orphans.deleted, 1); assert.strictEqual(r.body.orphans.bytes, 1000);
  });
  t('7-day grace: 6.9 days kept, 7.1 days deleted; core asks for exactly 604800 s', async () => {
    const f = new Fake(); const young = f.obj(p(), 6.9); const old = f.obj(p(), 7.1);
    const r = await run(f);
    assert.ok(f.objects.has(young)); assert.ok(!f.objects.has(old)); assert.strictEqual(r.body.orphans.deleted, 1);
    assert.strictEqual(GRACE_SECONDS, 604800); assert.ok(f.calls.filter((c) => c[0] === 'listOrphans').every((c) => c[3] === 604800));
    assert.strictEqual(r.body.grace_seconds, 604800);
  });
  t('.jpg thumb: unreferenced old .jpg removed, referenced .jpg thumb kept, .jpg in trash removed', async () => {
    const f = new Fake(); const ph = f.obj(p(G2, 'jpg')); const th = f.obj(p(G2, 'jpg')); f.note(ph, th);
    const lost = f.obj(p(G2, 'jpg')); const queued = f.queue(f.obj(p(G2, 'jpg'), 0.1));
    await run(f);
    assert.ok(f.objects.has(ph) && f.objects.has(th)); assert.ok(!f.objects.has(lost)); assert.ok(!f.objects.has(queued)); assert.strictEqual(f.trash.size, 0);
    assert.ok(isPhotoPath(th) && /\.jpg$/.test(th));
  });
  t('trash: queued and unreferenced -> object removed, then its row (even if younger than 7 days)', async () => {
    const f = new Fake(); const q = f.queue(f.obj(p(), 0.01));
    const r = await run(f);
    assert.ok(!f.objects.has(q)); assert.strictEqual(f.trash.size, 0);
    assert.strictEqual(r.body.trash.deleted, 1); assert.strictEqual(r.body.trash.rows_removed, 1);
    const i = f.calls.findIndex((c) => c[0] === 'removeObjects'); const j = f.calls.findIndex((c) => c[0] === 'forgetTrash');
    assert.ok(i >= 0 && j > i, 'row deleted only after the Storage delete');
  });
  t('trash: a referenced path queued in trash is NOT deleted; its row is dropped from the queue', async () => {
    const f = new Fake(); const q = f.queue(f.obj(p())); f.note(q);
    const r = await run(f);
    assert.ok(f.objects.has(q)); assert.strictEqual(f.trash.size, 0); assert.deepStrictEqual(f.removed(), []);
    assert.strictEqual(r.body.trash.referenced_dropped, 1); assert.strictEqual(r.body.trash.deleted, 0);
  });
  t('re-check right before delete: a path referenced after listing is kept (trash and orphan passes)', async () => {
    const f = new Fake(); const q = f.queue(f.obj(p())); const o = f.obj(p(G2));
    f.hooks.beforeRecheck = (paths) => { for (const x of paths) if (x === q || x === o) f.note(x); };
    const r = await run(f);
    assert.ok(f.objects.has(q) && f.objects.has(o)); assert.deepStrictEqual(f.removed(), []);
    assert.strictEqual(r.body.trash.referenced_skipped, 1); assert.strictEqual(r.body.orphans.referenced_skipped, 1);
    assert.strictEqual(f.trash.size, 0, 'referenced-again queue row dropped');
  });
  t('re-check failure: nothing deleted in that batch, 502 partial, rows kept', async () => {
    const f = new Fake(); const q = f.queue(f.obj(p())); f.fail.referenced = true;
    const r = await run(f);
    assert.strictEqual(r.status, 502); assert.strictEqual(r.body.error, 'partial'); assert.ok(f.objects.has(q)); assert.ok(f.trash.has(q)); assert.deepStrictEqual(f.removed(), []);
  });
  t('storage error keeps the trash rows; 502 partial; next run (storage back) finishes', async () => {
    const f = new Fake(); const a = f.queue(f.obj(p())); const b = f.queue(f.obj(p())); f.fail.storage = true;
    const r = await run(f);
    assert.strictEqual(r.status, 502); assert.ok(f.trash.has(a) && f.trash.has(b)); assert.strictEqual(r.body.trash.errors, 1); assert.strictEqual(r.body.trash.rows_removed, 0);
    assert.ok(!f.calls.some((c) => c[0] === 'forgetTrash'));
    f.fail.storage = false; const r2 = await run(f);
    assert.strictEqual(r2.status, 200); assert.strictEqual(f.trash.size, 0); assert.ok(!f.objects.has(a) && !f.objects.has(b));
  });
  t('not found in Storage: trash row is deleted and counted as not_found', async () => {
    const f = new Fake(); const ghost = f.queue(p());
    const r = await run(f);
    assert.strictEqual(r.status, 200); assert.ok(!f.trash.has(ghost)); assert.strictEqual(r.body.trash.not_found, 1); assert.strictEqual(r.body.trash.rows_removed, 1); assert.strictEqual(r.body.trash.deleted, 0);
  });
  t('malformed trash path and unrecognized bucket names are never touched', async () => {
    const f = new Fake(); f.trash.set('../etc/passwd', {}); f.obj(`${G1}/.emptyFolderPlaceholder`); f.obj(`${G1}/note.png`); f.obj(`${G1}/aaaaaaaa-1111-4111-8111-111111111111.jpeg`);
    const r = await run(f);
    assert.deepStrictEqual(f.removed(), []); assert.ok(f.trash.has('../etc/passwd')); assert.strictEqual(r.body.trash.invalid, 1); assert.strictEqual(r.body.orphans.unrecognized, 3);
  });
  t('batching: 25 queued, batch 10 x 2 batches -> 20 done, more:true; next run finishes; remove() never gets > batch_size', async () => {
    const f = new Fake(); for (let i = 0; i < 25; i++) f.queue(f.obj(p()));
    for (let i = 0; i < 13; i++) f.obj(p(G2));
    const r = await run(f, { dry_run: false, batch_size: 10, max_batches: 2 });
    assert.strictEqual(r.body.trash.deleted, 20); assert.strictEqual(r.body.trash.more, true); assert.strictEqual(f.trash.size, 5);
    assert.strictEqual(r.body.orphans.deleted, 13); assert.strictEqual(r.body.orphans.more, false);
    assert.ok(f.calls.filter((c) => c[0] === 'removeObjects').every((c) => c[1].length <= 10));
    assert.strictEqual(r.body.trash.batches, 2);
    const r2 = await run(f, { dry_run: false, batch_size: 10, max_batches: 2 });
    assert.strictEqual(r2.body.trash.deleted, 5); assert.strictEqual(r2.body.trash.more, false); assert.strictEqual(f.trash.size, 0);
  });
  t('orphan pass does not re-list paths still queued in trash (no double count) and keeps cursor order', async () => {
    const f = new Fake(); f.queue(f.obj(p()));
    const r = await run(f, { dry_run: true });
    assert.strictEqual(r.body.trash.candidates, 1); assert.strictEqual(r.body.orphans.candidates, 0);
  });
  t('dry run changes nothing and reports counts and bytes', async () => {
    const f = new Fake(); const ph = f.obj(p()); f.note(ph);
    f.queue(f.obj(p(), 1, 300)); const qr = f.queue(f.obj(p(), 1, 50)); f.note(qr); f.queue(p());
    f.obj(p(G2, 'jpg'), 8, 700); f.obj(p(G2), 8, 200); f.obj(p(G2), 2, 999);
    const before = JSON.stringify([[...f.objects.keys()].sort(), [...f.trash.keys()].sort()]);
    const r = await run(f, { dry_run: true });
    assert.strictEqual(r.status, 200); assert.strictEqual(r.body.dry_run, true);
    assert.strictEqual(JSON.stringify([[...f.objects.keys()].sort(), [...f.trash.keys()].sort()]), before);
    assert.ok(!f.calls.some((c) => ['removeObjects', 'forgetTrash', 'referenced'].includes(c[0])));
    assert.strictEqual(r.body.trash.candidates, 2); assert.strictEqual(r.body.trash.referenced_skipped, 1); assert.strictEqual(r.body.trash.bytes, 300);
    assert.strictEqual(r.body.orphans.candidates, 2); assert.strictEqual(r.body.orphans.bytes, 900);
  });
  t('dry run walks every page (keyset cursor) up to max_batches', async () => {
    const f = new Fake(); for (let i = 0; i < 7; i++) f.queue(f.obj(p()));
    const r = await run(f, { dry_run: true, batch_size: 3, max_batches: 10 });
    assert.strictEqual(r.body.trash.candidates, 7); assert.strictEqual(r.body.trash.batches, 3); assert.strictEqual(r.body.trash.more, false);
  });
  t('idempotent rerun: second real run deletes nothing and calls remove() never', async () => {
    const f = new Fake(); f.queue(f.obj(p())); f.obj(p(G2), 9); const keep = f.obj(p(G2), 9); f.note(keep);
    await run(f); const n = f.removed().length; f.calls = [];
    const r2 = await run(f);
    assert.strictEqual(n, 2); assert.strictEqual(r2.status, 200); assert.ok(!f.calls.some((c) => c[0] === 'removeObjects'));
    assert.strictEqual(r2.body.trash.scanned + r2.body.orphans.scanned, 0); assert.ok(f.objects.has(keep));
  });
  t('listTrash rpc error: 502 partial and no deletes in the trash pass', async () => {
    const f = new Fake(); const q = f.queue(f.obj(p())); f.fail.listTrash = true;
    const r = await run(f);
    assert.strictEqual(r.status, 502); assert.ok(f.objects.has(q)); assert.ok(f.trash.has(q)); assert.strictEqual(r.body.trash.errors, 1);
  });
  t('response never echoes the secret; logs never get it', async () => {
    const f = new Fake(); const logs = [];
    const r = await createHandler(f.deps({ log: (...a) => logs.push(a.join(' ')) }))(post({ dry_run: true }));
    assert.ok(!JSON.stringify(r).includes(SECRET)); assert.ok(!logs.join('\n').includes(SECRET));
  });

  // ---- wiring (static)
  const fnDir = path.join(__dirname, '../supabase/functions/sweep-game-photos');
  t('config.toml: sweep-game-photos has verify_jwt = false (gate is the secret header)', async () => {
    const c = fs.readFileSync(path.join(__dirname, '../supabase/config.toml'), 'utf8');
    assert.ok(/\[functions\.sweep-game-photos\]\s*\nverify_jwt = false/.test(c));
  });
  t('index.ts: secret from env only, service-role client, ignores Authorization, calls only the v31 RPCs', async () => {
    const s = fs.readFileSync(path.join(fnDir, 'index.ts'), 'utf8');
    assert.ok(/Deno\.env\.get\('SWEEP_GAME_PHOTOS_SECRET'\)/.test(s)); assert.ok(/SUPABASE_SERVICE_ROLE_KEY/.test(s));
    assert.ok(!/headers\.authorization|getUser|ANON_KEY/i.test(s.replace(/^\/\/.*$/gm, '')));
    const rpcs = [...s.matchAll(/rpc\('([a-z_]+)'/g)].map((m) => m[1]).sort();
    assert.deepStrictEqual(rpcs, ['sweep_photos_forget_trash', 'sweep_photos_list_orphans', 'sweep_photos_list_trash', 'sweep_photos_referenced']);
    assert.ok(/storage\.from\(BUCKET\)\.remove\(paths\)/.test(s) && /const BUCKET = 'game-photos'/.test(s));
    assert.ok(!/console\.log\([^)]*SECRET/.test(s));
  });

  let pass = 0;
  for (const [n, fn] of tests) {
    try { await fn(); pass++; } catch (e) { console.error('FAIL:', n, '\n ', e && e.stack); process.exitCode = 1; }
  }
  console.log(`sweep-game-photos core tests: ${pass}/${tests.length} passed`);
})();
