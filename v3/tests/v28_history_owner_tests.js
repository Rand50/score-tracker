// v28 QA-001 / UI-015: the player who recorded a shared game keeps Edit in History detail
// even when the game's cloud detail (get_game_detail) fails, is missing or is slow.
// Runs v26_history_detail.js in a vm sandbox with a minimal DOM stub and a fake engine/backend.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'v26_history_detail.js'), 'utf8');
const RT_SRC = fs.readFileSync(path.join(__dirname, '..', 'v26_record_tools.js'), 'utf8');
const OWNER = 'user-owner-0001', OTHER = 'user-other-0002', SID = 'shared-game-0a02', LID = 'local-game-0001';

function el() {
  return { hidden: true, innerHTML: '', className: '', style: {}, children: [], parentElement: null,
    classList: { _s: new Set(), add(c) { this._s.add(c); }, remove(c) { this._s.delete(c); }, toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); }, contains(c) { return this._s.has(c); } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; },
    appendChild(c) { this.children.push(c); c.parentElement = this; return c; }, contains() { return true; }, focus() {}, get offsetWidth() { return 0; } };
}
function makeSandbox() {
  const body = el();
  const document = { readyState: 'complete', body, documentElement: { style: { setProperty() {}, removeProperty() {} } }, activeElement: null,
    addEventListener() {}, getElementById() { return null; }, createElement: () => el() };
  const g = { document, console, setTimeout, clearTimeout, Promise, JSON, Date, Math, Number, String, Array, Object, Set, Map, RegExp, Error,
    addEventListener() {}, matchMedia: () => ({ matches: true }) };
  g.window = g; g.globalThis = g;
  vm.createContext(g);
  vm.runInContext(RT_SRC, g, { filename: 'v26_record_tools.js' });
  vm.runInContext(SRC, g, { filename: 'v26_history_detail.js' });
  return g;
}
function catanRecord(createdBy) {
  return { id: LID, type: 'catan', sharedGameId: SID, createdBy, endTime: '2026-11-29T20:00:00Z',
    players: [{ name: 'Audrey', score: 10 }, { name: 'Zach', score: 7 }], rounds: [], winner: 'Audrey' };
}
// detail: 'ok' | 'not_found' | 'error' | 'throw' | 'unavailable' | 'forbidden' | 'slow' | 'slow_ok'
function setup({ signedIn, recorder, detail, cloudCreatedBy, timeoutMs }) {
  const g = makeSandbox();
  const local = catanRecord(recorder);
  const user = signedIn ? { id: signedIn } : null;
  let resolveSlow = null;
  const cloudGame = { id: SID, game_key: 'catan', created_by: cloudCreatedBy === undefined ? recorder : cloudCreatedBy, created_by_name: 'Recorder',
    can_edit: (cloudCreatedBy === undefined ? recorder : cloudCreatedBy) === signedIn, is_owner: (cloudCreatedBy === undefined ? recorder : cloudCreatedBy) === signedIn,
    payload: { type: 'catan', players: local.players, rounds: [] }, players: [], edited_at: null };
  g.TallyItV26HistoryEngine = {
    entries: () => [local], user: () => user, games: () => [], local: (id) => (String(id) === LID ? local : null),
    applyLocalEdit: () => true, refresh() {}, refreshSocial() {}, canDelete: () => false, linkButton: () => ''
  };
  g.TallyItV26Backend = {
    getGameDetail: (id) => {
      assert.strictEqual(id, SID);
      if (detail === 'ok') return Promise.resolve({ ok: true, game: cloudGame });
      if (detail === 'throw') return Promise.reject(new Error('network down'));
      if (detail === 'slow') return new Promise(() => {});
      if (detail === 'slow_ok') return new Promise((res) => { resolveSlow = () => res({ ok: true, game: cloudGame }); });
      return Promise.resolve({ ok: false, error: detail });
    },
    updateGame: () => Promise.resolve({ ok: false, error: 'unavailable' })
  };
  const H = g.TallyItV26History;
  if (timeoutMs != null) H.setAdapter({ detailTimeoutMs: timeoutMs });
  return { g, H, resolveSlow: () => resolveSlow && resolveSlow() };
}

let pass = 0, fail = 0;
const queue = [];
function t(name, fn) { queue.push([name, fn]); }

// ---- the four acceptance cases ----
t('owner + cloud loaded -> Edit (source cloud)', async () => {
  const { H } = setup({ signedIn: OWNER, recorder: OWNER, detail: 'ok' });
  const d = await H.getGame(LID);
  assert.ok(d.ok); assert.strictEqual(d.source, 'cloud'); assert.strictEqual(d.canEdit, true);
});
t('owner + cloud failed (not_found) -> Edit from local copy, not Read-only (QA-001 repro)', async () => {
  const { H } = setup({ signedIn: OWNER, recorder: OWNER, detail: 'not_found' });
  const d = await H.getGame(LID);
  assert.ok(d.ok); assert.strictEqual(d.source, 'local'); assert.strictEqual(d.sharedId, SID);
  assert.strictEqual(d.canEdit, true, 'owner must see Edit when the cloud detail fails');
  assert.strictEqual(d.localId, LID);
});
t('non-owner + cloud loaded -> Read-only', async () => {
  const { H } = setup({ signedIn: OTHER, recorder: OWNER, detail: 'ok' });
  const d = await H.getGame(LID);
  assert.ok(d.ok); assert.strictEqual(d.source, 'cloud'); assert.strictEqual(d.canEdit, false);
});
t('non-owner + cloud failed (not_found) -> Read-only', async () => {
  const { H } = setup({ signedIn: OTHER, recorder: OWNER, detail: 'not_found' });
  const d = await H.getGame(LID);
  assert.ok(d.ok); assert.strictEqual(d.source, 'local'); assert.strictEqual(d.canEdit, false);
});

// ---- other failure shapes ----
for (const kind of ['error', 'throw', 'unavailable']) {
  t(`owner + cloud ${kind} -> Edit; non-owner + cloud ${kind} -> Read-only`, async () => {
    assert.strictEqual((await setup({ signedIn: OWNER, recorder: OWNER, detail: kind }).H.getGame(LID)).canEdit, true);
    assert.strictEqual((await setup({ signedIn: OTHER, recorder: OWNER, detail: kind }).H.getGame(LID)).canEdit, false);
  });
}
t('server says forbidden -> Read-only even if the local record claims this user', async () => {
  const d = await setup({ signedIn: OWNER, recorder: OWNER, detail: 'forbidden' }).H.getGame(LID);
  assert.strictEqual(d.canEdit, false);
});
t('local copy with no recorder id + cloud failed -> Read-only (ownership unknown)', async () => {
  const d = await setup({ signedIn: OWNER, recorder: null, detail: 'not_found' }).H.getGame(LID);
  assert.strictEqual(d.canEdit, false);
});
t('cloud loaded stays authoritative: created_by null (account deleted) -> Read-only', async () => {
  const d = await setup({ signedIn: OWNER, recorder: OWNER, detail: 'ok', cloudCreatedBy: null }).H.getGame(LID);
  assert.strictEqual(d.source, 'cloud'); assert.strictEqual(d.canEdit, false);
});
t('signed out + shared game -> Read-only (unchanged)', async () => {
  const d = await setup({ signedIn: null, recorder: OWNER, detail: 'not_found' }).H.getGame(LID);
  assert.strictEqual(d.canEdit, false);
});

// ---- slow cloud detail ----
t('owner + cloud slow (never answers) -> falls back to local Edit after the timeout', async () => {
  const { H } = setup({ signedIn: OWNER, recorder: OWNER, detail: 'slow', timeoutMs: 20 });
  const d = await H.getGame(LID);
  assert.strictEqual(d.source, 'local'); assert.strictEqual(d.canEdit, true); assert.strictEqual(d.pending, true);
});
t('non-owner + cloud slow -> Read-only after the timeout', async () => {
  const d = await setup({ signedIn: OTHER, recorder: OWNER, detail: 'slow', timeoutMs: 20 }).H.getGame(LID);
  assert.strictEqual(d.canEdit, false);
});
t('slow cloud detail that arrives late replaces the local fallback (cloud authoritative)', async () => {
  const s = setup({ signedIn: OWNER, recorder: OWNER, detail: 'slow_ok', cloudCreatedBy: null, timeoutMs: 20 });
  let late = null;
  const d = await s.H.getGame(LID, { onLate: (x) => { late = x; } });
  assert.strictEqual(d.source, 'local'); assert.strictEqual(d.canEdit, true);
  s.resolveSlow();
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(late, 'onLate called'); assert.strictEqual(late.source, 'cloud'); assert.strictEqual(late.canEdit, false);
});

let finished = false;
process.on('beforeExit', () => { if (!finished) { console.log('FAIL test run stalled (a getGame promise never settled)'); process.exitCode = 1; } });
(async () => {
  for (const [name, fn] of queue) {
    try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '-', String(e && e.stack || e).split('\n').slice(0, 2).join(' | ')); }
  }
  finished = true;
  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exit(1);
})();
