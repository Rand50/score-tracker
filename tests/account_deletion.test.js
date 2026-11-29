// Node tests for v3/account_deletion.js (window.TallyItAccount), vm sandbox like v26_backend.test.js.
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const src = fs.readFileSync(__dirname + '/../v3/account_deletion.js', 'utf8');
const sql = fs.readFileSync(__dirname + '/../supabase_v28_account_deletion.sql', 'utf8');
const J = (x) => JSON.parse(JSON.stringify(x));

function mkStorage(init) {
  const m = new Map(Object.entries(init || {}));
  return { get length() { return m.size; }, key: (i) => Array.from(m.keys())[i] ?? null, getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), _m: m };
}
function make({ user = { id: 'u1' }, rpc, invoke, noClient = false, noFunctions = false, ls = {}, ss = {}, scoreSignOut = true } = {}) {
  const calls = []; const events = []; let clock = 1000000;
  class D extends Date { static now() { return clock; } }
  const ctx = {
    setTimeout, clearTimeout, console, Math, JSON, Promise, Date: D,
    localStorage: mkStorage(ls), sessionStorage: mkStorage(ss),
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    dispatchEvent: (e) => { events.push({ type: e.type, detail: J(e.detail) }); },
    ScoreAuth: user === 'none' ? undefined : {
      getUser: async () => user,
      signOut: scoreSignOut ? async () => { calls.push({ name: 'ScoreAuth.signOut' }); } : undefined,
    },
  };
  if (!noClient) {
    ctx.sb = {
      rpc: async (name, args) => { calls.push({ name, args: J(args || {}) }); return rpc ? rpc(name, args) : { data: null, error: null }; },
      auth: { getSession: async () => ({ data: { session: null } }), signOut: async (o) => { calls.push({ name: 'auth.signOut', args: J(o || {}) }); return { error: null }; } },
    };
    if (!noFunctions) ctx.sb.functions = { invoke: async (name, opts) => { calls.push({ name: 'invoke:' + name, args: J(opts) }); return invoke ? invoke(name, opts) : { data: { ok: true }, error: null }; } };
  }
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  return { api: ctx.TallyItAccount, ctx, calls, events, tick: (ms) => { clock += ms; } };
}
const httpErr = (status, body, name = 'FunctionsHttpError') => ({ data: null, error: { name, message: 'Edge Function returned a non-2xx status code',
  context: { status, clone() { return this; }, json: async () => { if (body === undefined) throw new Error('no json'); return body; } } } });

const tests = []; const t = (n, f) => tests.push([n, f]);

t('adapter RPC names exist in the migration; function name matches the folder', () => {
  assert.ok(/create or replace function public\.export_my_data\(/.test(sql));
  assert.ok(/create or replace function public\.delete_my_account_prepare\(p_confirm text/.test(sql));
  assert.ok(src.includes("'export_my_data'") && src.includes("'is_admin'"));
  assert.ok(fs.existsSync(__dirname + '/../supabase/functions/delete-account/index.ts'));
  assert.strictEqual(make().api.FUNCTION_NAME, 'delete-account');
});
t('never throws: no client, throwing rpc/invoke, throwing auth', async () => {
  const a = make({ noClient: true });
  for (const r of [await a.api.exportMyData(), await a.api.deleteAccount({ confirm: 'DELETE' }), await a.api.canDeleteAccount(), await a.api.downloadMyData()]) assert.strictEqual(r.ok, false);
  const b = make({ rpc: () => { throw new Error('x'); }, invoke: () => { throw new Error('y'); } });
  assert.strictEqual((await b.api.exportMyData()).error, 'network');
  assert.strictEqual((await b.api.deleteAccount({ confirm: 'DELETE' })).error, 'network');
  const c = make(); c.ctx.ScoreAuth.getUser = async () => { throw new Error('auth'); };
  assert.strictEqual((await c.api.deleteAccount({ confirm: 'DELETE' })).error, 'not_signed_in');
});
t('deleteAccount: confirm must be exactly DELETE (no network call)', async () => {
  for (const c of [undefined, '', 'delete', 'DELETE ', 'Delete']) {
    const h = make(); const r = await h.api.deleteAccount({ confirm: c });
    assert.strictEqual(r.error, 'invalid_confirmation'); assert.strictEqual(h.calls.length, 0);
  }
});
t('deleteAccount: signed out -> not_signed_in, no invoke', async () => {
  const h = make({ user: null }); const r = await h.api.deleteAccount({ confirm: 'DELETE' });
  assert.strictEqual(r.error, 'not_signed_in'); assert.strictEqual(h.calls.length, 0);
});
t('deleteAccount success: invokes delete-account with {confirm}, signs out, clears gst_* + sessions, keeps house rules', async () => {
  const ls = { gst_cache: '{}', gst_active: '{}', gst_social_v1_u1_games: '[]', gst_v26_guest_favorites: '[]', gst_v26_guest_merged_u1: '1',
    gst_v24_pending_claim: 'x', tallyit_active_sessions_v1: '[]', tallyit_focused_session_id_v1: 's', tallyit_spoons_active: '{}',
    'sb-lezfdnqqfejqyxqwlcfg-auth-token': '{}', tallyit_house_rules_v1: '[]', other_site_key: 'keep' };
  const h = make({ ls, ss: { gst_pending_add_friend_v1: 'p', gst_v24_pending_claim: 'c', unrelated: 'k' } });
  const r = await h.api.deleteAccount({ confirm: 'DELETE' });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.signedOut, true);
  const inv = h.calls.find((c) => c.name === 'invoke:delete-account'); assert.deepStrictEqual(inv.args, { body: { confirm: 'DELETE' } });
  const names = h.calls.map((c) => c.name); assert.ok(names.indexOf('ScoreAuth.signOut') > names.indexOf('invoke:delete-account'));
  assert.deepStrictEqual(Array.from(h.ctx.localStorage._m.keys()).sort(), ['other_site_key', 'tallyit_house_rules_v1']);
  assert.deepStrictEqual(Array.from(h.ctx.sessionStorage._m.keys()), ['unrelated']);
  assert.strictEqual(r.cleared, 12);
  assert.deepStrictEqual(h.events.map((e) => e.type), ['tallyit:account-deleted']);
});
t('deleteAccount success without ScoreAuth.signOut falls back to local sb.auth.signOut', async () => {
  const h = make({ scoreSignOut: false }); const r = await h.api.deleteAccount({ confirm: 'DELETE' });
  assert.strictEqual(r.ok, true); const so = h.calls.find((c) => c.name === 'auth.signOut'); assert.deepStrictEqual(so.args, { scope: 'local' });
});
t('deleteAccount maps function errors and does NOT sign out or clear storage', async () => {
  for (const [st, body, want] of [[403, { ok: false, error: 'reauth_required', message: 'Sign in again' }, 'reauth_required'],
                                  [403, { ok: false, error: 'forbidden' }, 'forbidden'],
                                  [400, { ok: false, error: 'invalid_confirmation' }, 'invalid_confirmation'],
                                  [401, { ok: false, error: 'not_signed_in' }, 'not_signed_in'],
                                  [500, { ok: false, error: 'prepare_failed' }, 'prepare_failed']]) {
    const h = make({ invoke: () => httpErr(st, body), ls: { gst_cache: '{}' } });
    const r = await h.api.deleteAccount({ confirm: 'DELETE' });
    assert.strictEqual(r.ok, false); assert.strictEqual(r.error, want); assert.strictEqual(r.status, st);
    assert.ok(!h.calls.some((c) => /signOut/.test(c.name))); assert.strictEqual(h.ctx.localStorage.getItem('gst_cache'), '{}');
  }
  const h = make({ invoke: () => httpErr(500, { ok: false, error: 'delete_failed', prepared: true, message: 'retry' }) });
  const r = await h.api.deleteAccount({ confirm: 'DELETE' }); assert.strictEqual(r.error, 'delete_failed'); assert.strictEqual(r.prepared, true);
});
t('deleteAccount: 404 (function not deployed) -> unavailable latch, re-probe after 30s', async () => {
  let n = 0; const h = make({ invoke: () => { n++; return httpErr(404, { code: 'NOT_FOUND' }); } });
  assert.strictEqual((await h.api.deleteAccount({ confirm: 'DELETE' })).unavailable, true);
  assert.strictEqual((await h.api.deleteAccount({ confirm: 'DELETE' })).unavailable, true); assert.strictEqual(n, 1);
  assert.strictEqual(h.api.isMigrationReady(), false);
  h.tick(31000); await h.api.deleteAccount({ confirm: 'DELETE' }); assert.strictEqual(n, 2);
});
t('deleteAccount: relay/fetch error -> network; non-JSON 5xx -> server_error; no functions client -> unavailable', async () => {
  const a = make({ invoke: () => ({ data: null, error: { name: 'FunctionsFetchError', message: 'Failed to send' } }) });
  assert.strictEqual((await a.api.deleteAccount({ confirm: 'DELETE' })).error, 'network');
  const b = make({ invoke: () => httpErr(502, undefined) });
  assert.strictEqual((await b.api.deleteAccount({ confirm: 'DELETE' })).error, 'server_error');
  const c = make({ noFunctions: true }); assert.strictEqual((await c.api.deleteAccount({ confirm: 'DELETE' })).unavailable, true);
  const d = make({ invoke: () => ({ data: '{"ok":true}', error: null }) }); assert.strictEqual((await d.api.deleteAccount({ confirm: 'DELETE' })).ok, true);
  const e = make({ invoke: () => ({ data: { ok: false }, error: null }) }); assert.strictEqual((await e.api.deleteAccount({ confirm: 'DELETE' })).ok, false);
});
t('exportMyData: ok -> {ok, data}; refusal mapped; signed out -> not_signed_in (no rpc)', async () => {
  const h = make({ rpc: () => ({ data: { ok: true, format: 'tallyit-export-v1', games: [] }, error: null }) });
  const r = await h.api.exportMyData(); assert.strictEqual(r.ok, true); assert.strictEqual(r.data.format, 'tallyit-export-v1');
  assert.strictEqual(h.api.isMigrationReady(), true);
  const n = make({ rpc: () => ({ data: { ok: false, error: 'not_signed_in', message: 'Sign in first.' }, error: null }) });
  assert.strictEqual((await n.api.exportMyData()).error, 'not_signed_in');
  const s = make({ user: null }); assert.strictEqual((await s.api.exportMyData()).error, 'not_signed_in'); assert.strictEqual(s.calls.length, 0);
});
t('missing-migration latch: PGRST202/42883 -> unavailable; "schema cache" alone does NOT latch', async () => {
  let n = 0; const h = make({ rpc: () => { n++; return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.export_my_data' } }; } });
  assert.strictEqual((await h.api.exportMyData()).unavailable, true); assert.strictEqual((await h.api.exportMyData()).unavailable, true); assert.strictEqual(n, 1);
  h.tick(31000); await h.api.exportMyData(); assert.strictEqual(n, 2);
  let m = 0; const s = make({ rpc: () => { m++; return { data: null, error: { code: 'PGRST002', message: 'Could not query the database for the schema cache. Retrying.' } }; } });
  const r = await s.api.exportMyData(); assert.strictEqual(r.ok, false); assert.ok(!r.unavailable); await s.api.exportMyData(); assert.strictEqual(m, 2);
});
t('canDeleteAccount: admin -> allowed:false reason admin; player -> allowed; signed out', async () => {
  assert.deepStrictEqual(J(await make({ rpc: () => ({ data: true, error: null }) }).api.canDeleteAccount()), { ok: true, allowed: false, reason: 'admin' });
  assert.deepStrictEqual(J(await make({ rpc: () => ({ data: false, error: null }) }).api.canDeleteAccount()), { ok: true, allowed: true });
  assert.deepStrictEqual(J(await make({ user: null }).api.canDeleteAccount()), { ok: true, allowed: false, reason: 'not_signed_in' });
  assert.strictEqual((await make({ rpc: () => ({ data: null, error: { message: 'x' } }) }).api.canDeleteAccount()).ok, false);
});
t('downloadMyData: builds a JSON blob and clicks a download link', async () => {
  const clicked = [];
  const h = make({ rpc: () => ({ data: { ok: true, format: 'tallyit-export-v1' }, error: null }) });
  h.ctx.Blob = class { constructor(parts, o) { this.text = parts.join(''); this.type = o.type; } };
  h.ctx.URL = { createObjectURL: (b) => { clicked.push(b); return 'blob:x'; }, revokeObjectURL: () => {} };
  h.ctx.document = { body: { appendChild: () => {} }, createElement: () => ({ click() { clicked.push(this.download); }, remove() {} }) };
  const r = await h.api.downloadMyData();
  assert.strictEqual(r.ok, true); assert.ok(/^tallyit-export-\d{4}-\d{2}-\d{2}\.json$/.test(r.filename));
  assert.strictEqual(JSON.parse(clicked[0].text).format, 'tallyit-export-v1'); assert.strictEqual(clicked[1], r.filename);
  const n = make({ rpc: () => ({ data: { ok: true }, error: null }) }); assert.strictEqual((await n.api.downloadMyData()).error, 'download_unsupported');
});
t('clearLocalData({includeDevicePrefs}) also removes house rules; returns count', () => {
  const h = make({ ls: { gst_a: '1', tallyit_house_rules_v1: '[]', x: '1' } });
  assert.strictEqual(h.api.clearLocalData({ includeDevicePrefs: true }), 2);
  assert.deepStrictEqual(Array.from(h.ctx.localStorage._m.keys()), ['x']);
});

(async () => {
  let pass = 0, fail = 0;
  for (const [n, f] of tests) { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.stack); } }
  console.log(`account_deletion adapter: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
