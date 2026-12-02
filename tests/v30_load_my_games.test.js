// v30 gate: SocialAPI.loadMyGames must keep working while the v30 SQL is not live (no is_posted / has_note / has_photo / posted_at column, no get_game_note / set_game_posted RPC).
// Run: node tests/v30_load_my_games.test.js
const fs = require('fs'); const vm = require('vm'); const assert = require('assert');
const src = fs.readFileSync(__dirname + '/../v3/social_auth.js', 'utf8');
function store() { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }
const V30_COLS = /\b(is_posted|has_note|has_photo|posted_at|game_posted_at)\b/;
const ROW = { id: 'g1', client_game_id: 'c1', created_by: 'u1', group_id: null, game_type: 'hearts', version: null, target: null, winner: 'Rita',
  started_at: '2026-12-01T19:00:00Z', ended_at: '2026-12-01T20:00:00Z', created_at: '2026-12-01T20:00:00Z',
  payload: { type: 'hearts', players: [{ name: 'Rita', score: 10 }, { name: 'Gus', score: 3 }] },
  game_participants: [{ id: 'p1', user_id: 'u1', display_name: 'Rita', score: 10, is_winner: true, seat_order: 0, deleted_at: null }, { id: 'p2', user_id: null, display_name: 'Gus', score: 3, is_winner: false, seat_order: 1, deleted_at: null }] };
function make() {
  const calls = [];
  const sb = {
    rpc: async (name) => { calls.push(['rpc', name]); if (name === 'ensure_my_profile') return { data: { id: 'u1', display_name: 'Rita', friend_code: 'RITA-0001' }, error: null };
      return { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + name + ' in the schema cache' } }; },
    from: (table) => ({
      select: (cols) => {
        calls.push(['select', table, cols]);
        // a real server without v30 answers 42703 for any unknown column
        const bad = V30_COLS.test(String(cols));
        const res = bad ? { data: null, error: { code: '42703', message: 'column games.is_posted does not exist' } } : { data: table === 'games' ? [ROW] : [], error: null };
        const q = { order: () => q, limit: () => q, eq: () => q, in: () => q, maybeSingle: async () => ({ data: null, error: null }), then: (ok, no) => Promise.resolve(res).then(ok, no) };
        return q;
      },
    }),
    auth: { getSession: async () => ({ data: { session: null } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
    channel: () => ({ on() { return this; }, subscribe() { return this; } }),
  };
  const ctx = { localStorage: store(), sessionStorage: store(), URL, URLSearchParams, console,
    location: { search: '', hash: '', pathname: '/', href: 'https://tallyit.fun/', origin: 'https://tallyit.fun' }, history: { replaceState() {} }, document: { title: '' },
    ScoreAuth: { getUser: async () => ({ id: 'u1', email: 'rita@example.com' }) }, sb, setTimeout, clearTimeout };
  ctx.window = ctx; vm.createContext(ctx); vm.runInContext(src, ctx);
  return { api: ctx.SocialAPI, calls };
}
const tests = []; const t = (n, f) => tests.push([n, f]);
t('loadMyGames never asks for a v30 column (is_posted, has_note, has_photo, posted_at)', async () => {
  const h = make(); await h.api.loadMyGames({ includeLegacy: false });
  const sel = h.calls.filter((c) => c[0] === 'select' && c[1] === 'games');
  assert.ok(sel.length >= 1); sel.forEach((c) => assert.ok(!V30_COLS.test(c[2]), 'v30 column in games select: ' + c[2]));
});
t('v30 absent: loadMyGames returns the shared games, not the local fallback', async () => {
  const h = make(); const r = await h.api.loadMyGames({ includeLegacy: false });
  assert.strictEqual(r.isFallback, false); assert.strictEqual(r.games.length, 1); assert.strictEqual(r.games[0].winner, 'Rita');
  assert.ok(!r.error);
});
t('v30 absent: loading never calls a v30 RPC (get_game_note, set_game_posted, list_feed_games, list_friend_games)', async () => {
  const h = make(); await h.api.loadMyGames({ includeLegacy: false }); await h.api.loadMyGames({ includeLegacy: false });
  assert.ok(!h.calls.some((c) => c[0] === 'rpc' && /game_note|set_game_posted|list_feed_games|list_friend_games/.test(c[1])));
});
t('v30 absent: normalized rows carry no invented is_posted / has_note flags', async () => {
  const h = make(); const r = await h.api.loadMyGames({ includeLegacy: false });
  const g = r.games[0]; assert.ok(!('is_posted' in g) && !('has_note' in g) && !('has_photo' in g));
});
t('v30 absent: setGamePosted answers unavailable (never throws) and does not stop later loads', async () => {
  const h = make(); const r = await h.api.setGamePosted('g1', true); assert.strictEqual(r.ok, false); assert.strictEqual(r.unavailable, true);
  const l = await h.api.loadMyGames({ includeLegacy: false }); assert.strictEqual(l.isFallback, false);
});
(async () => {
  let pass = 0, fail = 0;
  for (const [n, f] of tests) { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.message); } }
  console.log(`v30 loadMyGames gate: ${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
