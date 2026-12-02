// v31: sw.js behaviour with a faked worker scope: install verification, GET_BUILD, network-first HTML with a timeout fallback, versioned asset cache.
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', '..', 'sw.js'), 'utf8');
const CACHE = /const CACHE_NAME = '([^']+)'/.exec(SRC)[1];
let pass = 0, fail = 0; const tests = [];
const t = (n, f) => tests.push([n, f]);
const ORIGIN = 'https://tallyit.test';

function makeWorld(over) {
  const w = Object.assign({ shell: '<meta name="score-tracker-build" content="' + CACHE + '">', fetchLog: [], delayHtml: 0, fail: new Set(), htmlDown: false, other: {} }, over || {});
  const stores = new Map(); // cacheName -> Map(url -> Response)
  const key = (r) => new URL(typeof r === 'string' ? r : r.url, ORIGIN + '/sw.js').href;
  const mkCache = (name) => { if (!stores.has(name)) stores.set(name, new Map()); const m = stores.get(name);
    return { put: async (r, res) => { m.set(key(r), res.clone()); }, match: async (r) => { const v = m.get(key(r)); return v ? v.clone() : undefined; } }; };
  const caches = { open: async (n) => mkCache(n), keys: async () => [...stores.keys()], delete: async (n) => stores.delete(n) };
  const handlers = {}; let skipped = false, claimed = false;
  const self = { location: new URL(ORIGIN + '/sw.js'), addEventListener: (n, f) => { handlers[n] = f; }, skipWaiting: async () => { skipped = true; }, clients: { claim: async () => { claimed = true; } } };
  const fetchImpl = async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init); const u = new URL(req.url);
    w.fetchLog.push({ path: u.pathname, cache: (init && init.cache) || req.cache });
    if (w.fail.has(u.pathname)) throw new TypeError('offline');
    if (u.pathname === '/game_tracker.html') { if (w.htmlDown) throw new TypeError('offline'); if (w.delayHtml) await new Promise((r) => setTimeout(r, w.delayHtml)); return new Response(w.shell, { status: w.htmlStatus || 200 }); }
    if (u.pathname === '/manifest.json') return new Response('{}', { status: 200 });
    if (w.other[u.pathname] !== undefined) return new Response(w.other[u.pathname], { status: 200 });
    return new Response('x', { status: 200 });
  };
  // like a real worker scope, relative Request URLs resolve against the worker script URL
  class SWRequest extends Request { constructor(i, o) { super(typeof i === 'string' ? new URL(i, ORIGIN + '/sw.js').href : i, o); } }
  const ctx = vm.createContext({ self, caches, fetch: fetchImpl, Request: SWRequest, Response, URL, Promise, setTimeout, clearTimeout, console });
  vm.runInContext(SRC, ctx);
  return { w, stores, handlers, self, state: () => ({ skipped, claimed }), caches };
}
const waitUntil = () => { const ps = []; return { ps, fn: (p) => ps.push(p) }; };
async function install(W) { const wu = waitUntil(); W.handlers.install({ waitUntil: wu.fn }); await Promise.all(wu.ps); }
async function navigate(W, p) {
  let resp; const wu = waitUntil(); const t0 = Date.now();
  const req = new Request(ORIGIN + p, { headers: { accept: 'text/html' } }); Object.defineProperty(req, 'mode', { value: 'navigate' });
  W.handlers.fetch({ request: req, respondWith: (pr) => { resp = pr; }, waitUntil: wu.fn });
  const res = await resp; W.lastAnswerMs = Date.now() - t0; await Promise.allSettled(wu.ps); return res;
}

t('install: precaches fresh (cache reload), then skipWaiting', async () => {
  const W = makeWorld(); await install(W);
  assert.ok(W.state().skipped); assert.ok(W.w.fetchLog.every((f) => f.cache === 'reload'), 'every precache fetch bypasses the 10 minute HTTP cache');
  assert.ok(W.stores.get(CACHE).size >= 2);
});
t('install: stale shell (old page behind new sw.js) fails the install, old worker keeps control', async () => {
  const W = makeWorld({ shell: '<meta name="score-tracker-build" content="v0-old">' });
  await assert.rejects(() => install(W), /stale shell/); assert.ok(!W.state().skipped);
});
t('install: shell or manifest unreachable fails the install; a missing art file does not', async () => {
  let W = makeWorld({ htmlDown: true }); await assert.rejects(() => install(W)); assert.ok(!W.state().skipped);
  W = makeWorld(); W.w.fail.add('/assets/games/flip7.svg'); await install(W); assert.ok(W.state().skipped);
});
t('activate: deletes other builds and claims clients', async () => {
  const W = makeWorld(); await W.caches.open('v30-old'); await W.caches.open(CACHE);
  const wu = waitUntil(); W.handlers.activate({ waitUntil: wu.fn }); await Promise.all(wu.ps);
  assert.strictEqual(JSON.stringify([...W.stores.keys()]), JSON.stringify([CACHE])); assert.ok(W.state().claimed);
});
t('message GET_BUILD answers with CACHE_NAME on the port; unknown messages are ignored', async () => {
  const W = makeWorld(); let got; W.handlers.message({ data: { type: 'GET_BUILD' }, ports: [{ postMessage: (m) => { got = m; } }] });
  assert.strictEqual(JSON.stringify(got), JSON.stringify({ build: CACHE })); W.handlers.message({ data: { type: 'nope' }, ports: [{ postMessage: () => { throw new Error('should not'); } }] });
});
t('HTML: network-first and revalidated (no-cache), result is cached for offline', async () => {
  const W = makeWorld(); await install(W); W.w.fetchLog.length = 0; W.w.shell = 'NEW PAGE ' + CACHE;
  const res = await navigate(W, '/game_tracker.html?claim=abc'); assert.strictEqual(await res.text(), 'NEW PAGE ' + CACHE);
  assert.strictEqual(W.w.fetchLog[0].cache, 'no-cache');
  const c = await W.caches.open(CACHE); assert.ok((await (await c.match('/game_tracker.html')).text()).startsWith('NEW PAGE'));
});
t('HTML: offline start serves the cached shell (including the bare / and a query string)', async () => {
  const W = makeWorld(); await install(W); W.w.htmlDown = true; W.w.fail.add('/');
  assert.ok((await (await navigate(W, '/game_tracker.html')).text()).includes(CACHE));
  assert.ok((await (await navigate(W, '/game_tracker.html?addFriend=1')).text()).includes(CACHE));
  assert.ok((await (await navigate(W, '/')).text()).includes(CACHE), '/ falls back to the shell');
});
t('HTML: a slow network (> 3.5s) answers from cache instead of hanging, and the fetch still finishes in the background', async () => {
  const W = makeWorld(); await install(W); W.w.delayHtml = 4200; W.w.shell = 'LATE ' + CACHE;
  const res = await navigate(W, '/game_tracker.html'); const dt = W.lastAnswerMs;
  assert.ok(dt < 4100, 'answered in ' + dt + 'ms'); assert.ok(dt >= 3300, 'waited about 3.5s first: ' + dt);
  assert.ok((await res.text()).includes(CACHE)); // cached copy served; navigate() awaited waitUntil so the late copy is now cached
  const c = await W.caches.open(CACHE); assert.ok((await (await c.match('/game_tracker.html')).text()).startsWith('LATE'));
});
t('HTML: a server error (5xx) falls back to the cached shell', async () => {
  const W = makeWorld(); await install(W); W.w.htmlStatus = 503;
  assert.ok((await (await navigate(W, '/game_tracker.html')).text()).includes(CACHE));
});
t('assets: served from this build cache first, filled from the network (revalidated) once', async () => {
  const W = makeWorld({ other: { '/assets/extra.svg': 'SVG1' } }); await install(W); W.w.fetchLog.length = 0;
  const get = async () => { let r; const req = new Request(ORIGIN + '/assets/extra.svg'); W.handlers.fetch({ request: req, respondWith: (p) => { r = p; }, waitUntil() {} }); const res = await r; await new Promise((x) => setTimeout(x, 20)); return res.text(); };
  assert.strictEqual(await get(), 'SVG1'); assert.strictEqual(W.w.fetchLog[0].cache, 'no-cache');
  W.w.other['/assets/extra.svg'] = 'SVG2'; W.w.fetchLog.length = 0; assert.strictEqual(await get(), 'SVG1', 'cache-first inside one build'); assert.strictEqual(W.w.fetchLog.length, 0);
});
t('non-GET and cross-origin requests are not intercepted', async () => {
  const W = makeWorld(); let used = 0; const h = { respondWith: () => { used++; }, waitUntil() {} };
  W.handlers.fetch(Object.assign({ request: new Request(ORIGIN + '/x', { method: 'POST', body: 'a' }) }, h));
  W.handlers.fetch(Object.assign({ request: new Request('https://abc.supabase.co/rest/v1/x') }, h)); assert.strictEqual(used, 0);
});
t('sw.js CACHE_NAME is the build slug, no emoji', () => { assert.ok(/^v\d+[a-z0-9-]*-\d{4}-\d{2}-\d{2}$/.test(CACHE), CACHE); assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(SRC)); });

(async () => {
  for (const [n, f] of tests) { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '-', e.message); } }
  console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0);
})();
