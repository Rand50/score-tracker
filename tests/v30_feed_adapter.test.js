// v30 Friends Feed client: SocialAPI.listFeedGames and SocialAPI.getGamePhotoUrls (v3/social_auth.js).
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const src = fs.readFileSync(__dirname + '/../v3/social_auth.js', 'utf8');
function store() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }

function make({ rpc, signMany, noStorage } = {}) {
  const calls = [];
  const sb = {
    rpc: async (name, args) => {
      calls.push(['rpc', name, JSON.parse(JSON.stringify(args))]);
      if (name === 'ensure_my_profile') return { data: { id: 'u1', display_name: 'Uma', friend_code: 'UMAX-0001' }, error: null };
      return rpc ? rpc(name, args) : { data: { ok: true, games: [], next_cursor: null }, error: null };
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }), in: async () => ({ data: [], error: null }) }) }),
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
    storage: noStorage ? undefined : { from: (bucket) => ({ createSignedUrls: async (paths, ttl) => {
      calls.push(['signMany', bucket, [...paths], ttl]);
      return signMany ? signMany(paths, ttl) : { data: paths.map((p) => ({ path: p, signedUrl: 'https://x.supabase.co/storage/v1/object/sign/' + bucket + '/' + p + '?token=t', error: null })), error: null };
    } }) },
  };
  const ctx = {
    localStorage: store(), sessionStorage: store(), URL, URLSearchParams, console,
    location: { search: '', hash: '', pathname: '/', href: 'https://tallyit.fun/', origin: 'https://tallyit.fun' },
    history: { replaceState() {} }, document: { title: '' },
    ScoreAuth: { getUser: async () => ({ id: 'u1', email: 'uma@example.com' }) },
    sb, setTimeout, clearTimeout,
  };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  return { api: ctx.SocialAPI, calls };
}
const feedCalls = (c) => c.filter((x) => x[0] === 'rpc' && x[1] === 'list_feed_games');
const tests = []; const t = (n, f) => tests.push([n, f]);
const P1 = 'cccccccc-0000-0000-0000-000000000001/22222222-2222-4222-8222-222222222222.webp';
const P2 = 'cccccccc-0000-0000-0000-000000000002/33333333-3333-4333-8333-333333333333.webp';

t('listFeedGames: first page sends null cursor and the client page size 10', async () => {
  const h = make({ rpc: () => ({ data: { ok: true, games: [{ game_id: 'g1' }], next_cursor: { posted_at: '2026-12-01T20:00:00Z', id: 'g1' } }, error: null }) });
  const r = await h.api.listFeedGames();
  assert.deepStrictEqual(feedCalls(h.calls)[0][2], { p_before_posted_at: null, p_before_id: null, p_limit: 10 });
  assert.strictEqual(r.ok, true); assert.strictEqual(r.games.length, 1); assert.strictEqual(r.next_cursor.id, 'g1');
});
t('listFeedGames: passes next_cursor through; limit clamped 1..50', async () => {
  const h = make();
  await h.api.listFeedGames({ posted_at: '2026-12-01T20:00:00Z', id: 'g9' }, 999);
  await h.api.listFeedGames(null, 0);
  await h.api.listFeedGames(null, 20);
  const c = feedCalls(h.calls).map((x) => x[2]);
  assert.deepStrictEqual(c[0], { p_before_posted_at: '2026-12-01T20:00:00Z', p_before_id: 'g9', p_limit: 50 });
  assert.strictEqual(c[1].p_limit, 10); assert.strictEqual(c[2].p_limit, 20);
});
t('listFeedGames: last page -> next_cursor null, games [] when missing', async () => {
  const r = await make({ rpc: () => ({ data: { ok: true }, error: null }) }).api.listFeedGames();
  assert.strictEqual(r.ok, true); assert.deepStrictEqual(JSON.parse(JSON.stringify(r.games)), []); assert.strictEqual(r.next_cursor, null);
});
t('listFeedGames: half a cursor refused locally (no RPC)', async () => {
  const h = make(); const r = await h.api.listFeedGames({ id: 'g1' });
  assert.strictEqual(r.terminal, true); assert.strictEqual(r.error, 'invalid_input'); assert.strictEqual(feedCalls(h.calls).length, 0);
});
t('listFeedGames: terminal / unavailable / retry, never throws', async () => {
  for (const e of ['not_signed_in', 'invalid_input']) {
    const r = await make({ rpc: () => ({ data: { ok: false, error: e }, error: null }) }).api.listFeedGames();
    assert.strictEqual(r.terminal, true); assert.strictEqual(r.error, e);
  }
  assert.strictEqual((await make({ rpc: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.list_feed_games' } }) }).api.listFeedGames()).unavailable, true);
  assert.strictEqual((await make({ rpc: () => { throw new Error('Failed to fetch'); } }).api.listFeedGames()).retry, true);
  assert.strictEqual((await make({ rpc: () => ({ data: null, error: { code: '57014', message: 'timeout' } }) }).api.listFeedGames()).retry, true);
});
t('getGamePhotoUrls: one createSignedUrls call, 600 s default, game-photos bucket, deduped', async () => {
  const h = make(); const r = await h.api.getGamePhotoUrls([P1, P2, P1]);
  const s = h.calls.filter((c) => c[0] === 'signMany');
  assert.strictEqual(s.length, 1); assert.strictEqual(s[0][1], 'game-photos'); assert.strictEqual(s[0][3], 600);
  assert.deepStrictEqual(s[0][2], [P1, P2]);
  assert.strictEqual(r.ok, true); assert.ok(/game-photos/.test(r.urls[P1]) && r.urls[P2]); assert.strictEqual(r.failed.length, 0);
  assert.strictEqual(r.expires_in, 600); assert.ok(r.expires_at > Date.now());
});
t('getGamePhotoUrls: ttl capped at 3600, minimum 1', async () => {
  const h = make(); await h.api.getGamePhotoUrls([P1], 99999); await h.api.getGamePhotoUrls([P1], 60);
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'signMany').map((c) => c[3]), [3600, 60]);
  assert.strictEqual(h.api.PHOTO_URL_TTL_MAX_SECONDS, 3600);
});
t('getGamePhotoUrls: invalid paths never sent and reported failed; per-path denial -> failed', async () => {
  const h = make({ signMany: (paths) => ({ data: paths.map((p) => (p === P2 ? { path: p, signedUrl: null, error: 'Object not found' } : { path: p, signedUrl: 'https://s/' + p, error: null })), error: null }) });
  const r = await h.api.getGamePhotoUrls([P1, '../etc/passwd', P2, null]);
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'signMany')[0][2], [P1, P2]);
  assert.strictEqual(r.ok, true); assert.ok(r.urls[P1]); assert.ok(!(P2 in r.urls));
  assert.deepStrictEqual(JSON.parse(JSON.stringify(r.failed)).sort(), ['../etc/passwd', P2, null].sort());
});
t('getGamePhotoUrls (G1): .jpg thumbs are signed like .webp; .jpeg / .JPG / .png never sent', async () => {
  const J = P1.replace('.webp', '.jpg');
  const h = make(); const r = await h.api.getGamePhotoUrls([J, P1.replace('.webp', '.jpeg'), P1.replace('.webp', '.JPG'), P1.replace('.webp', '.png')]);
  const sent = h.calls.filter((x) => x[0] === 'signMany');
  assert.strictEqual(sent.length, 1); assert.deepStrictEqual(sent[0][2], [J]);
  assert.strictEqual(r.ok, true); assert.ok(r.urls[J]); assert.strictEqual(r.failed.length, 3);
});
t('getGamePhotoUrls: empty / non-array input -> ok with nothing, no call', async () => {
  const h = make();
  assert.strictEqual((await h.api.getGamePhotoUrls([])).ok, true);
  assert.strictEqual((await h.api.getGamePhotoUrls('x')).ok, true);
  assert.strictEqual(h.calls.filter((c) => c[0] === 'signMany').length, 0);
});
t('getGamePhotoUrls: whole-call error or offline -> ok:false (UI shows placeholders), never throws', async () => {
  assert.strictEqual((await make({ signMany: () => ({ data: null, error: { message: 'boom' } }) }).api.getGamePhotoUrls([P1])).ok, false);
  assert.strictEqual((await make({ signMany: () => { throw new Error('Failed to fetch'); } }).api.getGamePhotoUrls([P1])).error, 'Failed to fetch');
  assert.strictEqual((await make({ noStorage: true }).api.getGamePhotoUrls([P1])).error, 'offline');
});

(async () => {
  let pass = 0, fail = 0;
  for (const [n, f] of tests) {
    try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.message); }
  }
  console.log(`v30 feed adapter: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
