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
  const { createHandler, isRecentSignIn, decodeJwtPayload, bearerToken, isAllowedOrigin, corsHeaders } = core;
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
      removePhotos: over.removePhotos ? async (paths) => { calls.push(['removePhotos', paths]); return over.removePhotos(paths); } : undefined,
      revokeSessions: over.noRevoke ? undefined : async (id) => { calls.push(['revokeSessions', id]); return over.revokeSessions ? over.revokeSessions(id) : { error: null }; },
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
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'revokeSessions', 'deleteUser']);
    assert.strictEqual(h.calls[2][1], 'DELETE'); assert.strictEqual(h.calls[4][1], 'u1');
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], 'https://tallyit.fun');
    assert.strictEqual(r.headers['Vary'], 'Origin');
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

  t('CORS: tallyit.fun and localhost reflected; other origins fall back to tallyit.fun', async () => {
    assert.strictEqual(isAllowedOrigin('https://tallyit.fun'), true);
    assert.strictEqual(isAllowedOrigin('http://localhost:54333'), true);
    assert.strictEqual(isAllowedOrigin('http://127.0.0.1:3000'), true);
    assert.strictEqual(isAllowedOrigin('https://localhost'), true);
    assert.strictEqual(isAllowedOrigin('https://evil.example'), false);
    assert.strictEqual(isAllowedOrigin('https://tallyit.fun.evil.example'), false);
    assert.strictEqual(corsHeaders('https://tallyit.fun')['Access-Control-Allow-Origin'], 'https://tallyit.fun');
    assert.strictEqual(corsHeaders('http://localhost:8080')['Access-Control-Allow-Origin'], 'http://localhost:8080');
    assert.strictEqual(corsHeaders('https://evil.example')['Access-Control-Allow-Origin'], 'https://tallyit.fun');
    const h = make();
    const allowed = await h.handle({ method: 'OPTIONS', headers: { origin: 'https://tallyit.fun' } });
    assert.strictEqual(allowed.status, 204);
    assert.strictEqual(allowed.headers['Access-Control-Allow-Origin'], 'https://tallyit.fun');
    const local = await h.handle({ method: 'OPTIONS', headers: { origin: 'http://localhost:54333' } });
    assert.strictEqual(local.headers['Access-Control-Allow-Origin'], 'http://localhost:54333');
    const blocked = await h.handle(post({ confirm: 'DELETE' }));
    // post() has no Origin -> default production origin, not *
    assert.strictEqual(blocked.headers['Access-Control-Allow-Origin'], 'https://tallyit.fun');
    const req = post({ confirm: 'DELETE' }); req.headers.origin = 'https://evil.example';
    const r = await h.handle(req);
    assert.strictEqual(r.status, 200);
    assert.strictEqual(r.headers['Access-Control-Allow-Origin'], 'https://tallyit.fun');
  });
  t('revokeSessions runs after prepare and before deleteUser; failure still deletes', async () => {
    const h = make({ revokeSessions: () => ({ error: { message: 'skip' } }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'revokeSessions', 'deleteUser']);
  });
  t('revokeSessions may be omitted; delete still proceeds', async () => {
    const h = make({ noRevoke: true });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'deleteUser']);
  });
  t('retry after delete_failed: prepare is called again, then deleteUser', async () => {
    let n = 0;
    const h = make({
      deleteUser: () => { n += 1; return n === 1 ? { error: { status: 500, message: 'x' } } : { error: null }; },
    });
    const first = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(first.status, 500); assert.strictEqual(first.body.prepared, true);
    const second = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(second.status, 200);
    assert.deepStrictEqual(names(h.calls), [
      'getUser', 'isAdmin', 'prepare', 'revokeSessions', 'deleteUser',
      'getUser', 'isAdmin', 'prepare', 'revokeSessions', 'deleteUser',
    ]);
  });
  t('index.ts reads secrets only from env and keeps them out of responses/logs', () => {
    const src = fs.readFileSync(path.join(__dirname, '../supabase/functions/delete-account/index.ts'), 'utf8');
    assert.ok(/Deno\.env\.get\('SUPABASE_SERVICE_ROLE_KEY'\)/.test(src));
    assert.ok(!/eyJ[A-Za-z0-9_-]{10,}/.test(src), 'no hard-coded JWT-looking keys');
    assert.ok(/rpc\('delete_my_account_prepare'/.test(src) && /auth\.admin\.deleteUser/.test(src) && /rpc\('is_admin'\)/.test(src));
    assert.ok(/jsr:@supabase\/supabase-js@2\.119\.2/.test(src), 'supabase-js is pinned');
    assert.ok(/auth\.getUser\(token\)/.test(src), 'verifies the Bearer token itself');
    assert.ok(/auth\.admin\.signOut\(userId, 'global'\)/.test(src));
    assert.ok(!/log\([^)]*(token|SERVICE_ROLE_KEY)/.test(src));
    const cfg = fs.readFileSync(path.join(__dirname, '../supabase/config.toml'), 'utf8');
    assert.ok(/\[functions\.delete-account\]/.test(cfg) && /verify_jwt\s*=\s*true/.test(cfg));
    assert.ok(/--no-verify-jwt/.test(cfg) && /auth\.getUser/.test(cfg));
  });

  // ---- v30: game photos
  const PA = 'aaaaaaaa-0000-0000-0000-000000000003/55555555-5555-4555-8555-555555555555.webp';
  const PB = 'aaaaaaaa-0000-0000-0000-000000000003/66666666-6666-4666-8666-666666666666.jpg';
  t('v30: photo_paths from prepare are removed after prepare, before deleteUser', async () => {
    const h = make({ prepare: () => ({ data: { ok: true, photo_paths: [PA, PB] }, error: null }), removePhotos: () => ({ error: null }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(r.body, { ok: true });
    assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'removePhotos', 'revokeSessions', 'deleteUser']);
    assert.deepStrictEqual(h.calls[3][1], [PA, PB]);
  });
  t('v30: removePhotos error or throw is logged and does not block deleteUser', async () => {
    for (const rp of [() => ({ error: { message: 'storage down' } }), () => { throw new Error('boom'); }]) {
      const h = make({ prepare: () => ({ data: { ok: true, photo_paths: [PA] }, error: null }), removePhotos: rp });
      const r = await h.handle(post({ confirm: 'DELETE' }));
      assert.strictEqual(r.status, 200);
      assert.deepStrictEqual(names(h.calls), ['getUser', 'isAdmin', 'prepare', 'removePhotos', 'revokeSessions', 'deleteUser']);
    }
  });
  t('v30: no / empty / malformed photo_paths -> removePhotos not called (pre-v30 SQL is fine)', async () => {
    for (const pp of [undefined, [], ['../etc/passwd', 'x/y.png', 42, null]]) {
      const h = make({ prepare: () => ({ data: { ok: true, photo_paths: pp }, error: null }), removePhotos: () => ({ error: null }) });
      const r = await h.handle(post({ confirm: 'DELETE' }));
      assert.strictEqual(r.status, 200); assert.ok(!names(h.calls).includes('removePhotos'));
    }
  });
  t('v30: photoPaths keeps only well-formed game-photos paths, de-duplicated', async () => {
    assert.deepStrictEqual(core.photoPaths({ photo_paths: [PA, PA, 'bad', PB] }), [PA, PB]);
    assert.deepStrictEqual(core.photoPaths(null), []);
  });
  t('v30 G1: .jpg thumbnails are removed like .webp ones; .jpeg / upper case / other types are never sent', async () => {
    const TJ = 'aaaaaaaa-0000-0000-0000-000000000003/77777777-7777-4777-8777-777777777777.jpg';
    const TW = 'aaaaaaaa-0000-0000-0000-000000000003/88888888-8888-4888-8888-888888888888.webp';
    const bad = [TJ.replace('.jpg', '.jpeg'), TJ.replace('.jpg', '.JPG'), TJ.replace('.jpg', '.png'), TJ.replace('.jpg', '_thumb.jpg'), TJ + '.webp'];
    assert.deepStrictEqual(core.photoPaths({ photo_paths: [PA, TJ, PB, TW, ...bad] }), [PA, TJ, PB, TW]);
    const h = make({ prepare: () => ({ data: { ok: true, photo_paths: [TJ, ...bad] }, error: null }), removePhotos: () => ({ error: null }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 200); assert.deepStrictEqual(h.calls[3][1], [TJ]);
  });
  t('v30: prepare failure -> no photo removal', async () => {
    const h = make({ prepare: () => ({ data: null, error: { message: 'x' } }), removePhotos: () => ({ error: null }) });
    const r = await h.handle(post({ confirm: 'DELETE' }));
    assert.strictEqual(r.status, 500); assert.ok(!names(h.calls).includes('removePhotos'));
  });
  t('v30: index.ts removes from the game-photos bucket with the service role, then trash rows', async () => {
    const src = fs.readFileSync(path.join(__dirname, '../supabase/functions/delete-account/index.ts'), 'utf8');
    assert.ok(/admin!\.storage\.from\('game-photos'\)\.remove\(batch\)/.test(src));
    assert.ok(/from\('game_photo_trash'\)\.delete\(\)\.in\('path', batch\)/.test(src));
  });

  let pass = 0, fail = 0;
  for (const [n, f] of tests) {
    try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.message); }
  }
  console.log(`delete-account core: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
