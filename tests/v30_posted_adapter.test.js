// v30 posting: SocialAPI.saveSharedGame(game, {posted}) and SocialAPI.setGamePosted (v3/social_auth.js).
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const src = fs.readFileSync(__dirname + '/../v3/social_auth.js', 'utf8');
function store() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }

function make({ upsert, rpc, storageSign } = {}) {
  const calls = [];
  const sb = {
    rpc: async (name, args) => {
      calls.push(['rpc', name, args]);
      if (name === 'ensure_my_profile') return { data: { id: 'u1', display_name: 'Rita', friend_code: 'RITA-0001' }, error: null };
      return rpc ? rpc(name, args) : { data: { ok: true }, error: null };
    },
    from: (table) => ({
      upsert: (rec, opts) => ({ select: () => ({ single: async () => {
        calls.push(['upsert', table, JSON.parse(JSON.stringify(rec)), opts]);
        return upsert ? upsert(rec, calls) : { data: { id: 'g1', ...rec, is_posted: rec.is_posted === true }, error: null };
      } }) }),
      delete: () => ({ eq: async () => { calls.push(['delete', table]); return { error: null }; } }),
      insert: async (rows) => { calls.push(['insert', table, rows]); return { error: null }; },
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }), in: async () => ({ data: [], error: null }) }),
    }),
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    storage: { from: (bucket) => ({ createSignedUrl: async (path, ttl) => {
      calls.push(['signed', bucket, path, ttl]);
      return storageSign ? storageSign(path, ttl) : { data: { signedUrl: 'https://x.supabase.co/storage/v1/object/sign/' + bucket + '/' + path + '?token=t' }, error: null };
    } }) },
  };
  const ctx = {
    localStorage: store(), sessionStorage: store(), URL, URLSearchParams, console,
    location: { search: '', hash: '', pathname: '/', href: 'https://tallyit.fun/', origin: 'https://tallyit.fun' },
    history: { replaceState() {} }, document: { title: '' },
    ScoreAuth: { getUser: async () => ({ id: 'u1', email: 'rita@example.com' }) },
    sb, setTimeout, clearTimeout,
  };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  return { api: ctx.SocialAPI, calls };
}
const GAME = { id: 'local-1', type: 'hearts', endTime: '2026-12-01T20:00:00Z', winner: 'Rita', players: [{ name: 'Rita', score: 10 }, { name: 'Gus', score: 3 }] };
const upserts = (c) => c.filter((x) => x[0] === 'upsert');
const tests = []; const t = (n, f) => tests.push([n, f]);

t('plain Log does not send is_posted (column default false)', async () => {
  const h = make(); const r = await h.api.saveSharedGame(GAME);
  assert.strictEqual(r.ok, true); assert.ok(!('is_posted' in upserts(h.calls)[0][2])); assert.strictEqual(r.posted_pending, undefined);
});
t('Log and post sends is_posted:true on the insert; no extra RPC', async () => {
  const h = make(); const r = await h.api.saveSharedGame(GAME, { posted: true });
  assert.strictEqual(upserts(h.calls)[0][2].is_posted, true); assert.strictEqual(r.game.is_posted, true);
  assert.ok(!h.calls.some((c) => c[0] === 'rpc' && c[1] === 'set_game_posted'));
});
t('re-save of an existing unposted game with posted -> set_game_posted RPC', async () => {
  const h = make({ upsert: (rec) => ({ data: { id: 'g1', ...rec, is_posted: false }, error: null }), rpc: () => ({ data: { ok: true, game_id: 'g1', is_posted: true, posted_at: '2026-12-01T20:00:00Z' }, error: null }) });
  const r = await h.api.saveSharedGame(GAME, { posted: true });
  const c = h.calls.find((x) => x[0] === 'rpc' && x[1] === 'set_game_posted');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(c[2])), { p_game_id: 'g1', p_posted: true });
  assert.strictEqual(r.game.is_posted, true); assert.strictEqual(r.posted_pending, undefined);
});
t('v30 column missing: retries without is_posted, posted_pending, does not latch local-only', async () => {
  let n = 0;
  const h = make({ upsert: (rec) => (++n === 1 ? { data: null, error: { code: 'PGRST204', message: "Could not find the 'is_posted' column of 'games' in the schema cache" } } : { data: { id: 'g1', ...rec }, error: null }) });
  const r = await h.api.saveSharedGame(GAME, { posted: true });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.posted_pending, true); assert.strictEqual(upserts(h.calls).length, 2);
  assert.ok(!('is_posted' in upserts(h.calls)[1][2])); assert.strictEqual(h.api.isMigrationReady(), true);
});
t('offline post RPC on re-save -> posted_pending (v28 pending pattern retries setGamePosted)', async () => {
  const h = make({ upsert: (rec) => ({ data: { id: 'g1', ...rec, is_posted: false }, error: null }), rpc: () => { throw new Error('Failed to fetch'); } });
  const r = await h.api.saveSharedGame(GAME, { posted: true });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.posted_pending, true);
});
t('setGamePosted: ok / terminal / unavailable / retry / bad args, never throws', async () => {
  assert.strictEqual((await make({ rpc: () => ({ data: { ok: true, is_posted: false, posted_at: null }, error: null }) }).api.setGamePosted('g1', false)).is_posted, false);
  for (const e of ['not_found', 'forbidden', 'invalid_input']) {
    const r = await make({ rpc: () => ({ data: { ok: false, error: e }, error: null }) }).api.setGamePosted('g1', true);
    assert.strictEqual(r.terminal, true); assert.strictEqual(r.error, e);
  }
  assert.strictEqual((await make({ rpc: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.set_game_posted' } }) }).api.setGamePosted('g1', true)).unavailable, true);
  assert.strictEqual((await make({ rpc: () => { throw new Error('offline'); } }).api.setGamePosted('g1', true)).retry, true);
  assert.strictEqual((await make({ rpc: () => ({ data: { ok: false, error: 'not_signed_in' }, error: null }) }).api.setGamePosted('g1', true)).retry, true);
  const h = make(); const b = await h.api.setGamePosted('g1', 'yes');
  assert.strictEqual(b.terminal, true); assert.ok(!h.calls.some((c) => c[1] === 'set_game_posted'));
});

const PH = 'aaaaaaaa-0000-0000-0000-000000000001/11111111-1111-4111-8111-111111111111.webp';
t('getGamePhotoUrl: 600 s default, capped at 3600, game-photos bucket', async () => {
  const h = make();
  assert.strictEqual(h.api.PHOTO_URL_TTL_SECONDS, 600);
  const r = await h.api.getGamePhotoUrl(PH);
  assert.strictEqual(r.ok, true); assert.strictEqual(r.expires_in, 600); assert.ok(/game-photos/.test(r.url));
  await h.api.getGamePhotoUrl(PH, 99999); await h.api.getGamePhotoUrl(PH, 60);
  const s = h.calls.filter((c) => c[0] === 'signed');
  assert.deepStrictEqual(s.map((c) => c[3]), [600, 3600, 60]); assert.ok(s.every((c) => c[1] === 'game-photos'));
});
t('getGamePhotoUrl: bad path refused locally; storage denial (unposted / not a viewer) -> ok:false', async () => {
  const h = make({ storageSign: () => ({ data: null, error: { message: 'Object not found' } }) });
  assert.strictEqual((await h.api.getGamePhotoUrl('../x.webp')).error, 'invalid_input');
  assert.strictEqual(h.calls.filter((c) => c[0] === 'signed').length, 0);
  const r = await h.api.getGamePhotoUrl(PH); assert.strictEqual(r.ok, false);
});

(async () => {
  let pass = 0, fail = 0;
  for (const [n, f] of tests) {
    try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.message); }
  }
  console.log(`v30 posted adapter: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
