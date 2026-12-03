// v30 posting retry: a "Log and post" saved while v30 is not on the server (SocialAPI.saveSharedGame -> posted_pending) stays queued
// (localStorage tt_v30_pending), is retried by the v28 History retry loop (TallyItV26History.syncPendingAll -> TallyItV30.retryPending)
// and posts once, only when v30 is live. Runs v30_notes.js / v26_history_detail.js in vm sandboxes with a minimal DOM stub.
const assert = require('assert'); const fs = require('fs'); const path = require('path'); const vm = require('vm');
const N_SRC = fs.readFileSync(path.join(__dirname, '..', 'v30_notes.js'), 'utf8');
const H_SRC = fs.readFileSync(path.join(__dirname, '..', 'v26_history_detail.js'), 'utf8');
const RT_SRC = fs.readFileSync(path.join(__dirname, '..', 'v26_record_tools.js'), 'utf8');
const SID = '0a0a0a0a-0000-4000-8000-000000000001', UID = 'user-1';
const tick = (n) => new Promise((r) => setTimeout(r, n || 5));
function el() {
  return { hidden: true, innerHTML: '', className: '', style: {}, children: [], parentElement: null, textContent: '',
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; }, contains() { return true; }, focus() {}, get offsetWidth() { return 0; } };
}
function store() { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) }; }
function sandbox(extra) {
  const document = { readyState: 'complete', body: el(), documentElement: { style: { setProperty() {}, removeProperty() {} }, classList: el().classList }, activeElement: null,
    addEventListener() {}, getElementById() { return null; }, createElement: () => el(), querySelector() { return null; }, querySelectorAll() { return []; } };
  const g = Object.assign({ document, console, Promise, JSON, Date, Math, Number, String, Array, Object, Set, Map, RegExp, Error, Uint8Array, URL,
    setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, matchMedia: () => ({ matches: true }), localStorage: store() }, extra || {});
  g.window = g; g.globalThis = g; vm.createContext(g); return g;
}
// v30 notes module with a fake backend; live = whether get_game_note exists on the "server"
function notesEnv({ live, postResult }) {
  const calls = [];
  const state = { live, postResult };
  const g = sandbox({
    sb: { rpc: async (fn) => { calls.push(['rpc', fn]); return state.live ? { data: { ok: false, error: 'not_found' }, error: null } : { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.' + fn + ' in the schema cache' } }; }, from() { return { select() { return { in: async () => ({ data: [], error: null }) }; } }; } },
    TallyItV26HistoryEngine: { user: () => ({ id: UID }), entries: () => [], refresh() {} },
    SocialAPI: { saveSharedGame: async () => ({ ok: true }), setGamePosted: async (id, p) => { calls.push(['setGamePosted', id, p]); return typeof state.postResult === 'function' ? state.postResult() : state.postResult; } }
  });
  vm.runInContext(N_SRC, g, { filename: 'v30_notes.js' });
  return { g, V: g.TallyItV30, calls, state };
}
const queue = []; const t = (n, f) => queue.push([n, f]);
const pending = (V) => V._pending.all();
const posts = (calls) => calls.filter((c) => c[0] === 'setGamePosted');

t('posted_pending: the job is queued unposted, even if the row says is_posted', async () => {
  const e = notesEnv({ live: false, postResult: { ok: false, unavailable: true } });
  await e.V._afterSave({ id: 'L1' }, { ok: true, game: { id: SID, is_posted: true }, posted_pending: true }, { posted: true, note: null, photo: null });
  const j = pending(e.V).L1; assert.ok(j, 'job queued'); assert.strictEqual(j.posted, true); assert.strictEqual(j.postedDone, false); assert.strictEqual(j.sid, SID);
  assert.notStrictEqual(j.failed, true);
});
t('posted_pending + v30 absent: queued, not failed, retryPending does nothing and never calls the RPC again', async () => {
  const e = notesEnv({ live: false, postResult: { ok: false, unavailable: true } });
  await e.V._afterSave({ id: 'L1' }, { ok: true, game: { id: SID }, posted_pending: true }, { posted: true });
  const n = posts(e.calls).length; assert.strictEqual(n, 1);
  e.V.retryPending(true); e.V.retryPending(true); await tick();
  assert.strictEqual(posts(e.calls).length, n, 'no retry while v30 is absent'); assert.ok(pending(e.V).L1 && !pending(e.V).L1.failed);
});
t('posted_pending + v30 goes live: retryPending posts once and clears the queue', async () => {
  const e = notesEnv({ live: false, postResult: { ok: false, unavailable: true } });
  await e.V._afterSave({ id: 'L1' }, { ok: true, game: { id: SID }, posted_pending: true }, { posted: true });
  e.state.live = true; e.state.postResult = { ok: true, is_posted: true };
  assert.strictEqual(await e.V.probe(true), true);
  const before = posts(e.calls).length;
  e.V.retryPending(true); await tick(20);
  assert.strictEqual(posts(e.calls).length, before + 1); assert.strictEqual(pending(e.V).L1, undefined, 'queue cleared');
  e.V.retryPending(true); await tick(); assert.strictEqual(posts(e.calls).length, before + 1, 'nothing left to retry');
});
t('concurrent retries (History load + online + v28 loop) post once', async () => {
  const e = notesEnv({ live: true, postResult: { ok: false, unavailable: true } });
  await e.V.probe(true);
  await e.V._afterSave({ id: 'L2' }, { ok: true, game: { id: SID }, posted_pending: true }, { posted: true });
  let release; const gate = new Promise((r) => { release = r; });
  e.state.postResult = () => gate.then(() => ({ ok: true, is_posted: true }));
  const before = posts(e.calls).length;
  e.V.retryPending(true); e.V.retryPending(true); e.V.retryPending(true); await tick();
  assert.strictEqual(posts(e.calls).length, before + 1, 'one in flight');
  release(); await tick(20); assert.strictEqual(pending(e.V).L2, undefined);
});
t('terminal answer (forbidden) stops retrying and flags the failed post', async () => {
  const e = notesEnv({ live: true, postResult: { ok: false, error: 'forbidden', terminal: true } });
  await e.V.probe(true);
  await e.V._afterSave({ id: 'L3' }, { ok: true, game: { id: SID }, posted_pending: true }, { posted: true });
  const j = pending(e.V).L3; assert.ok(j && j.failed === true);
  const n = posts(e.calls).length; e.V.retryPending(true); await tick(); assert.strictEqual(posts(e.calls).length, n);
});
t('normal Log and post (no posted_pending, is_posted true): no extra RPC, nothing queued', async () => {
  const e = notesEnv({ live: true, postResult: { ok: true } });
  await e.V.probe(true);
  await e.V._afterSave({ id: 'L4' }, { ok: true, game: { id: SID, is_posted: true } }, { posted: true });
  assert.strictEqual(posts(e.calls).length, 0); assert.strictEqual(pending(e.V).L4, undefined);
});
t('posted by the save (adapter sent is_posted): the History flags show posted at once; posted_pending does not', async () => {
  const e = notesEnv({ live: true, postResult: { ok: true } });
  await e.V._afterSave({ id: 'L5' }, { ok: true, game: { id: SID, is_posted: true } }, { posted: true });
  assert.strictEqual(e.V._flags.get(SID) && e.V._flags.get(SID).is_posted, true, 'posted flag set without a flags fetch');
  const SID2 = '0a0a0a0a-0000-4000-8000-000000000002';
  const e2 = notesEnv({ live: false, postResult: { ok: false, unavailable: true } });
  await e2.V._afterSave({ id: 'L6' }, { ok: true, game: { id: SID2, is_posted: true }, posted_pending: true }, { posted: true });
  assert.ok(!(e2.V._flags.get(SID2) && e2.V._flags.get(SID2).is_posted), 'a pending post never shows as posted');
  const e3 = notesEnv({ live: true, postResult: { ok: true } });
  await e3.V._afterSave({ id: 'L7' }, { ok: true, game: { id: SID } }, { posted: false });
  assert.ok(!(e3.V._flags.get(SID) && e3.V._flags.get(SID).is_posted), 'Log game (private) never sets posted');
});
t('v28 loop: syncPendingAll calls TallyItV30.retryPending with the force flag', async () => {
  const g = sandbox({ TallyItV26HistoryEngine: { entries: () => [], user: () => ({ id: UID }), games: () => [], local: () => null, refresh() {}, refreshSocial() {} }, TallyItV26Backend: {} });
  const seen = []; g.TallyItV30 = { retryPending: (f) => seen.push(f) };
  vm.runInContext(RT_SRC, g); vm.runInContext(H_SRC, g, { filename: 'v26_history_detail.js' });
  seen.length = 0; await g.TallyItV26History.syncPendingAll(true); await g.TallyItV26History.syncPendingAll(false);
  assert.strictEqual(JSON.stringify(seen), "[true,false]", JSON.stringify(seen));
});
t('v28 loop: signed out -> no v30 retry; TallyItV30 missing or throwing never breaks the sweep', async () => {
  const mk = (user, v30) => { const g = sandbox({ TallyItV26HistoryEngine: { entries: () => [], user: () => user, games: () => [], local: () => null, refresh() {}, refreshSocial() {} }, TallyItV26Backend: {} });
    if (v30) g.TallyItV30 = v30; vm.runInContext(RT_SRC, g); vm.runInContext(H_SRC, g); return g; };
  let n = 0;
  await mk(null, { retryPending: () => n++ }).TallyItV26History.syncPendingAll(true); assert.strictEqual(n, 0);
  assert.strictEqual(JSON.stringify(await mk({ id: UID }, null).TallyItV26History.syncPendingAll(true)), "[]");
  assert.strictEqual(JSON.stringify(await mk({ id: UID }, { retryPending() { throw new Error('boom'); } }).TallyItV26History.syncPendingAll(true)), "[]");
});
(async () => {
  let pass = 0, fail = 0;
  for (const [n, f] of queue) { try { await f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, '\n  ', e && e.stack ? e.stack.split('\n').slice(0, 3).join('\n  ') : e); } }
  console.log(`${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
