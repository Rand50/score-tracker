// Tests for supabase/functions/delete-account/core.mjs (pure core of the Edge Function).
const assert = require('assert');
const path = require('path');
const { pathToFileURL } = require('url');
const fs = require('fs');

const NOW = Date.parse('2026-11-28T18:00:00Z');
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const jwt = (claims) => 'h.' + b64u(claims) + '.sig';
const secAgo = (s) => Math.floor(NOW / 1000) - s;

(async () => {
  const core = await import(pathToFileURL(path.join(__dirname, '../supabase/functions/delete-account/core.mjs')).href);
  const { createHandler, isRecentSignIn, decodeJwtPayload, bearerToken } = core;
  const tests = [];
  const t = (n, f) => tests.push([n, f]);

  function make(over = {}) {
    const calls = [];
    const user = over.user === undefined ? { id: 'u1', last_sign_in_at: new Date(NOW - 2 * 60 * 1000).toISOString() } : over.user;
    const deps = {
      now: () => NOW,
      getUser: async (tok) => { calls.push(['getUser', tok]); return over.getUser ? over.getUser(tok) : { user, error: null }; },
      isAdmin: async (tok) => { calls.push(['isAdmin']); return over.isAdmin ? over.isAdmin(tok) : { admin: false, error: null }; },
      prepare: async (tok, c) => { calls.push(['prepare', c]); return over.prepare ? over.prepare(tok, c) : { data: { ok: true, deleted_games: 1 }, error: null }; },
      deleteUser: async (id) => { calls.push(['deleteUser', id]); return over.deleteUser ? over.deleteUser(id) : { error: null }; },
      misconfigured: !!over.misconfigured,
    };
    return { handle: createHandler(deps), calls };
  }
  const post = (body, token = jwt({ sub: 'u1', iat: secAgo(5) })) =>
    ({ method: 'POST', headers: token ? { authorization: 'Bearer ' + token } : {}, body: typeof body === 'string' ? body : JSON.stringify(body) });
  const names = (calls) => calls.map((c) => c[0]);

  t('happy path: prepare as user, then deleteUser, 200 {ok:true}', async () => {
    const h = make(); const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.body, { ok: true });
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'deleteUser']);
    assert.strictEqual(h.calls[2][1], 'DELETE'); assert.strictEqual(h.calls[3][1], 'u1');
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], '*');
  });
  t('OPTIONS preflight 204, GET 405', async () => {
    const h = make();
    assert.strictEqual((await h.handle({ method: 'OPTIONS', headers: {} })).status, 204);
    assert.strictEqual((await h.handle({ method: 'GET', headers: {} })).status, 405);
    assert.strictEqual(h.calls.length, 0);
  });
  t('no bearer token -> 401 not_signed_in, nothing called', async () => {
    const h = make(); const r = await h.handle(post({ confirm: 'DELETE' }, null));
    assert.strictEqual(r.status, 401); assert.strictEqual(r.body.error, 'not_signed_in'); assert.strictEqual(h.calls.length, 0);
  });
  t('invalid / expired JWT -> 401, no prepare or delete', async () => {
    const h = make({ getUser: () => ({ user: null, error: { message: 'invalid JWT' } }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 401); assert.deepStrictEqual(names(h.calls), ['getUser']);
  });
  t('confirm missing / wrong case / bad JSON -> 400, nothing destructive', async () => {
    for (const b of [{}, { confirm: 'delete' }, { confirm: ' DELETE' }, null]) {
      const h = make(); const r = await h.handle(post(b));
      assert.strictEqual(r.status, 400); assert.strictEqual(r.body.error, 'invalid_confirmation');
      assert.ok(!names(h.calls).includes('prepare') && !names(h.calls).includes('deleteUser'));
    }
    const h = make(); const r = await h.handle(post('{not json'));
    assert.strictEqual(r.status, 400); assert.strictEqual(r.body.error, 'bad_request');
  });
  t('admin -> 403 forbidden, never prepares or deletes', async () => {
    const h = make({ isAdmin: () => ({ admin: true, error: null }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'forbidden');
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin']);
  });
  t('admin check error -> 500, nothing deleted', async () => {
    const h = make({ isAdmin: () => ({ admin: false, error: { message: 'down' } }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.ok(!names(h.calls).includes('deleteUser'));
  });
  t('stale sign-in -> 403 reauth_required even with a fresh iat', async () => {
    const h = make({ user: { id: 'u1', last_sign_in_at: new Date(NOW - 3600e3).toISOString() } });
    const r = await h.handle(post({ confirm: 'DELETE' }, jwt({ sub: 'u1', iat: secAgo(1) })));
    assert.strictEqual(r.status, 403); assert.strictEqual(r.body.error, 'reauth_required');
    assert.ok(!names(h.calls).includes('prepare'));
  });
  t('recent amr timestamp counts as a recent sign-in', async () => {
    const h = make({ user: { id: 'u1', last_sign_in_at: new Date(NOW - 3600e3).toISOString() } });
    const r = await h.handle(post({ confirm: 'DELETE' }, jwt({ sub: 'u1', amr: [{ method: 'otp', timestamp: secAgo(120) }] })));
    assert.strictEqual(r.status, 200);
  });
  t('isRecentSignIn edges: 10 min ok, 11 min not, future skew rejected, missing -> false', () => {
    assert.strictEqual(isRecentSignIn({ last_sign_in_at: new Date(NOW - 600e3).toISOString() }, null, NOW), true);
    assert.strictEqual(isRecentSignIn({ last_sign_in_at: new Date(NOW - 660e3).toISOString() }, null, NOW), false);
    assert.strictEqual(isRecentSignIn({ last_sign_in_at: new Date(NOW + 3600e3).toISOString() }, null, NOW), false);
    assert.strictEqual(isRecentSignIn({}, {}, NOW), false);
    assert.strictEqual(isRecentSignIn(null, { amr: [{ timestamp: 'x' }] }, NOW), false);
  });
  t('RPC transport error -> 500 prepare_failed, auth user NOT deleted', async () => {
    const h = make({ prepare: () => ({ data: null, error: { code: 'XX000', message: 'boom' } }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, 'prepare_failed'); assert.ok(!names(h.calls).includes('deleteUser'));
  });
  t('RPC refusals map to status and stop before deleteUser', async () => {
    for (const [err, st] of [['forbidden', 403], ['reauth_required', 403], ['invalid_confirmation', 400], ['not_signed_in', 401], ['weird', 500]]) {
      const h = make({ prepare: () => ({ data: { ok: false, error: err, message: 'm' }, error: null }) });
      const r = await h.handle(post({ confirm: 'DELETE' }));
      assert.strictEqual(r.status, st, err); assert.strictEqual(r.body.error, err); assert.ok(!names(h.calls).includes('deleteUser'));
    }
  });
  t('deleteUser failure -> 500 delete_failed with prepared:true', async () => {
    const h = make({ deleteUser: () => ({ error: { status: 500, message: 'x' } }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, 'delete_failed'); assert.strictEqual(r.body.prepared, true);
  });
  t('throwing dependency -> 500 server_error, never throws', async () => {
    const h = make({ getUser: () => { throw new Error('net'); } });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, 'server_error');
  });
  t('misconfigured (missing env) -> 500 before touching anything', async () => {
    const h = make({ misconfigured: true }); const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.strictEqual(r.body.error, 'misconfigured'); assert.strictEqual(h.calls.length, 0);
  });
  t('helpers: bearerToken, decodeJwtPayload (base64url, unicode)', () => {
    assert.strictEqual(bearerToken('Bearer abc'), 'abc'); assert.strictEqual(bearerToken('bearer  x.y.z '), 'x.y.z');
    assert.strictEqual(bearerToken('Basic abc'), null); assert.strictEqual(bearerToken(undefined), null);
    assert.deepStrictEqual(decodeJwtPayload(jwt({ sub: 'u1', name: 'Zoë' })), { sub: 'u1', name: 'Zoë' });
    assert.strictEqual(decodeJwtPayload('garbage'), null);
  });
  t('index.ts reads secrets only from env and keeps them out of responses/logs', () => {
    const src = fs.readFileSync(path.join(__dirname, '../supabase/functions/delete-account/index.ts'), 'utf8');
    assert.ok(/Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)/.test(src));
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(src), 'no hard-coded JWT-looking keys');
    assert.ok(/rpc\('delete_my_account_prepare'/.test(src) && /auth\.admin\.deleteUser/.test(src) && /rpc\('is_admin'\)/.test(src));
    assert.ok(!/log\([^)]*(token|SERVICE_ROLE_KEY)/.test(src));
  });

  let pass = 0, fail = 0;
  for (const [n, f] of tests) {
    try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.message); }
  }
  console.log(`delete-account core: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
