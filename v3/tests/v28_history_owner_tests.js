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


// ======================= v28 follow-up: owner edits sync to the cloud =======================
// Harness: a mutable device store (applyLocalEdit replaces the record like engine.js does) and a fake cloud that applies
// update_game_record's rules (owner only, expected_edited_at conflict check, game_id must match).
function syncSetup(opts) {
  const o = opts || {};
  const g = makeSandbox();
  const listeners = {};
  g.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  // re-run the module so init() registers its 'online' listener on this sandbox
  vm.runInContext(SRC, g, { filename: 'v26_history_detail.js' });
  const store = [catanRecord(OWNER)];
  if (o.localMeta) store[0].meta = { ...o.localMeta };
  const user = { id: o.signedIn || OWNER };
  const cloud = { id: SID, game_key: 'catan', created_by: o.cloudCreatedBy === undefined ? OWNER : o.cloudCreatedBy, created_by_name: 'Recorder',
    edited_at: o.cloudEditedAt || null, payload: { type: 'catan', players: clone(store[0].players), rounds: [] }, players: [] };
  const net = { detail: o.detail || 'ok', update: o.update || 'ok', detailWaiters: [], updates: [], clock: o.clock || '2026-12-01T03:00:00.000Z' };
  const view = () => ({ ...cloud, payload: clone(cloud.payload), can_edit: cloud.created_by === user.id, is_owner: cloud.created_by === user.id });
  g.TallyItV26HistoryEngine = {
    entries: () => store.slice(), user: () => user, games: () => [],
    local: (id) => store.find((r) => String(r.id) === String(id)) || null,
    applyLocalEdit: (id, rec) => { const i = store.findIndex((r) => String(r.id) === String(id)); if (i < 0) return false; store[i] = { ...clone(rec), id: store[i].id }; return true; },
    refresh() {}, refreshSocial() {}, canDelete: () => true, linkButton: () => ''
  };
  g.TallyItV26Backend = {
    getGameDetail: () => {
      if (net.detail === 'ok') return Promise.resolve({ ok: true, game: view() });
      if (net.detail === 'offline') return Promise.resolve({ ok: false, error: 'TypeError: Failed to fetch' });
      if (net.detail === 'forbidden') return Promise.resolve({ ok: false, error: 'forbidden' });
      if (net.detail === 'hold') return new Promise((res) => net.detailWaiters.push(() => res({ ok: true, game: view() })));
      return Promise.resolve({ ok: false, error: net.detail });
    },
    updateGame: (id, edit, uopts) => {
      net.updates.push({ id, edit: clone(edit), expected: (uopts || {}).expectedEditedAt || null });
      if (net.update === 'offline') return Promise.resolve({ ok: false, error: 'TypeError: Failed to fetch' });
      if (net.update !== 'ok') return Promise.resolve({ ok: false, error: net.update });
      if (cloud.created_by !== user.id) return Promise.resolve({ ok: false, error: 'forbidden' });
      if (edit.game_id && edit.game_id !== id) return Promise.resolve({ ok: false, error: 'invalid_input', message: 'game_id does not match' });
      const exp = (uopts || {}).expectedEditedAt || null;
      if (exp && (!cloud.edited_at || Date.parse(cloud.edited_at) !== Date.parse(exp))) return Promise.resolve({ ok: false, error: 'conflict' });
      cloud.payload = clone(edit.game.payload); cloud.edited_at = net.clock;
      return Promise.resolve({ ok: true, game: view() });
    }
  };
  const H = g.TallyItV26History;
  H.setAdapter({ detailTimeoutMs: o.timeoutMs == null ? 20 : o.timeoutMs });
  return { g, H, store, cloud, net, listeners, local: () => store[0] };
}
function clone(x) { return x == null ? x : JSON.parse(JSON.stringify(x)); }
const tick = (ms) => new Promise((r) => setTimeout(r, ms || 5));
const edited = (rec, a, b) => { const r = clone(rec); r.players[0].score = a; r.players[1].score = b; return r; };
const pend = (rec) => rec && rec.meta && rec.meta.v28PendingEdit;

t('sync (1): edit while the cloud copy is still loading, then it loads -> edit lands in the cloud, not overwritten by the old copy', async () => {
  const s = syncSetup({ detail: 'hold' });
  await s.H.open(LID);
  let st = s.H._state();
  assert.strictEqual(st.data.source, 'local'); assert.strictEqual(st.data.canEdit, true); assert.strictEqual(st.data.pending, true);
  const r = await s.H.commitEdit(st.data, edited(st.data.record, 12, 7));
  assert.ok(r.ok); assert.ok(pend(s.local()), 'device copy flagged pending'); assert.strictEqual(s.local().players[0].score, 12);
  assert.strictEqual(s.net.updates.length, 0, 'no blind write before the cloud copy is read');
  s.H._state().data = r.data; // what save() does
  s.net.detail = 'ok';
  s.net.detailWaiters.splice(0).forEach((f) => f()); // the slow first read and the sync read both answer with the old copy
  const res = await r.sync; await tick();
  assert.strictEqual(res.status, 'synced');
  assert.strictEqual(s.net.updates.length, 1); assert.strictEqual(s.net.updates[0].id, SID); assert.strictEqual(s.net.updates[0].edit.game_id, SID);
  assert.strictEqual(s.cloud.payload.players[0].score, 12, 'cloud has the edit');
  assert.ok(!pend(s.local()), 'pending cleared'); assert.strictEqual(s.local().players[0].score, 12);
  assert.ok(!JSON.stringify(s.cloud.payload).includes('v28PendingEdit'), 'sync flag never uploaded');
  st = s.H._state();
  assert.strictEqual(st.data.source, 'cloud'); assert.strictEqual(st.data.canEdit, true); assert.strictEqual(st.data.record.players[0].score, 12);
});
t('sync (2): edit while offline stays pending, then retry on History load and on online succeeds', async () => {
  const s = syncSetup({ detail: 'offline' });
  await s.H.open(LID);
  const d = s.H._state().data;
  assert.strictEqual(d.canEdit, true);
  const r = await s.H.commitEdit(d, edited(d.record, 15, 7));
  s.H._state().data = r.data;
  const res = await r.sync;
  assert.strictEqual(res.status, 'pending'); assert.ok(pend(s.local()), 'still pending'); assert.strictEqual(s.local().players[0].score, 15);
  assert.ok(/sync to the cloud when you are back online/.test(s.H._state().data.notice));
  // History load while still offline: no loss, still pending
  const again = await s.H.syncPendingAll(true);
  assert.strictEqual(again[0].status, 'pending'); assert.ok(pend(s.local()));
  // back online: the 'online' listener retries
  s.net.detail = 'ok';
  assert.ok((s.listeners.online || []).length >= 1, 'online listener registered');
  s.listeners.online.forEach((f) => f());
  for (let i = 0; i < 20 && pend(s.local()); i++) await tick();
  assert.ok(!pend(s.local()), 'synced after online'); assert.strictEqual(s.cloud.payload.players[0].score, 15);
  assert.strictEqual(s.H._state().data.source, 'cloud');
});
t('sync (2b): pending edit from an earlier session retries on the next History load (decorate)', async () => {
  const s = syncSetup({ localMeta: { v28PendingEdit: { at: '2026-12-01T02:00:00.000Z', sharedId: SID, base: null } } });
  s.local().players[0].score = 21;
  s.H.decorate();
  for (let i = 0; i < 20 && pend(s.local()); i++) await tick();
  assert.ok(!pend(s.local())); assert.strictEqual(s.cloud.payload.players[0].score, 21);
});
t('sync (3a): server refuses the write (not owner) -> read-only and the cloud copy is shown', async () => {
  const s = syncSetup({ detail: 'not_found' });
  await s.H.open(LID);
  const d = s.H._state().data;
  assert.strictEqual(d.canEdit, true);
  s.cloud.created_by = OTHER; // the server's view of ownership differs from the device copy
  const r = await s.H.commitEdit(d, edited(d.record, 30, 7));
  s.H._state().data = r.data;
  s.net.detail = 'not_found';
  const res = await r.sync;
  assert.strictEqual(res.status, 'refused'); assert.strictEqual(s.net.updates.length, 1);
  assert.ok(!pend(s.local()), 'pending cleared'); assert.ok(s.local().meta.v28SyncRefused, 'refusal remembered');
  assert.strictEqual(s.H._state().data.canEdit, false);
  assert.strictEqual(s.cloud.payload.players[0].score, 10, 'cloud untouched');
  // reopened while the cloud copy still fails: stays read-only
  const again = await s.H.getGame(LID); assert.strictEqual(again.canEdit, false);
});
t('sync (3b): refused when the cloud copy loads but says not owner -> device copy replaced by the cloud copy, read-only', async () => {
  const s = syncSetup({ detail: 'offline' });
  await s.H.open(LID);
  const d = s.H._state().data;
  const r = await s.H.commitEdit(d, edited(d.record, 30, 7));
  s.H._state().data = r.data;
  await r.sync;
  s.cloud.created_by = OTHER; s.net.detail = 'ok';
  const [res] = await s.H.syncPendingAll(true);
  assert.strictEqual(res.status, 'refused'); assert.strictEqual(s.net.updates.length, 0);
  assert.strictEqual(s.local().players[0].score, 10, 'device copy reverted to the cloud copy'); assert.ok(!pend(s.local()));
  const v = s.H._state().data; assert.strictEqual(v.canEdit, false); assert.strictEqual(v.record.players[0].score, 10);
});
t('sync (3c): seat_deleted from the server is a refusal too', async () => {
  const s = syncSetup({ detail: 'not_found', update: 'seat_deleted' });
  await s.H.open(LID);
  const d = s.H._state().data;
  const r = await s.H.commitEdit(d, edited(d.record, 30, 7));
  s.H._state().data = r.data;
  const res = await r.sync;
  assert.strictEqual(res.status, 'refused'); assert.strictEqual(s.H._state().data.canEdit, false); assert.ok(!pend(s.local()));
});
t('sync (4a): an older cloud copy never overwrites a pending edit (game-edited event, late cloud answer, sync read)', async () => {
  const base = '2026-11-30T10:00:00.000Z';
  const s = syncSetup({ detail: 'hold', update: 'offline', cloudEditedAt: base,
    localMeta: { v28CloudEditedAt: base, v28PendingEdit: { at: '2026-12-01T01:00:00.000Z', sharedId: SID, base } } });
  s.local().players[0].score = 44;
  await s.H.open(LID); // cloud slow -> device copy with the pending edit
  assert.strictEqual(s.H._state().data.record.players[0].score, 44); assert.strictEqual(s.H._state().data.canEdit, true);
  // an old game-edited broadcast (cloud copy from before the edit) changes nothing
  const older = { ...clone(s.cloud), can_edit: true, is_owner: true };
  (s.listeners['tallyit:game-edited'] || []).forEach((f) => f({ detail: { game_id: SID, game: older } }));
  assert.ok((s.listeners['tallyit:game-edited'] || []).length >= 1, 'game-edited listener registered');
  assert.strictEqual(s.local().players[0].score, 44); assert.ok(pend(s.local()));
  assert.strictEqual(s.H._state().data.record.players[0].score, 44);
  // the slow cloud answer (old copy) arrives late, and the sync's own read sees the old copy while the write is offline
  s.net.detail = 'ok';
  s.net.detailWaiters.splice(0).forEach((f) => f());
  const res = await s.H._state().sync; await tick();
  assert.strictEqual(res.status, 'pending');
  assert.strictEqual(s.local().players[0].score, 44); assert.ok(pend(s.local()));
  assert.strictEqual(s.H._state().data.record.players[0].score, 44); assert.strictEqual(s.H._state().data.canEdit, true);
  const reopened = await s.H.getGame(LID);
  assert.strictEqual(reopened.record.players[0].score, 44); assert.strictEqual(reopened.pending, true);
  // writes land on top of the copy the edit was based on (expected_edited_at = base)
  s.net.update = 'ok';
  const done = await s.H.syncPending(LID);
  assert.strictEqual(done.status, 'synced'); assert.strictEqual(s.net.updates.at(-1).expected, base); assert.strictEqual(s.cloud.payload.players[0].score, 44);
});
t('sync (4b): both changed -> newest wins by edit time', async () => {
  // cloud edited after base but before the device edit -> device edit wins
  const base = '2026-11-30T10:00:00.000Z';
  let s = syncSetup({ cloudEditedAt: '2026-11-30T12:00:00.000Z', localMeta: { v28PendingEdit: { at: '2026-11-30T13:00:00.000Z', sharedId: SID, base } } });
  s.local().players[0].score = 50; s.cloud.payload.players[0].score = 33;
  let res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'synced'); assert.strictEqual(s.cloud.payload.players[0].score, 50);
  // cloud edited after the device edit -> cloud wins, device copy takes the cloud copy
  s = syncSetup({ cloudEditedAt: '2026-11-30T14:00:00.000Z', localMeta: { v28PendingEdit: { at: '2026-11-30T13:00:00.000Z', sharedId: SID, base } } });
  s.local().players[0].score = 50; s.cloud.payload.players[0].score = 33;
  res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'superseded'); assert.strictEqual(s.net.updates.length, 0);
  assert.strictEqual(s.local().players[0].score, 33); assert.ok(!pend(s.local()));
});
t('sync (4d): cloud unchanged since the edit was made -> device edit wins even if the device clock is behind', async () => {
  const base = '2026-11-30T15:00:00.000Z';
  const s = syncSetup({ cloudEditedAt: base, localMeta: { v28PendingEdit: { at: '2026-11-30T14:59:00.000Z', sharedId: SID, base } } });
  s.local().players[0].score = 70;
  const res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'synced'); assert.strictEqual(s.net.updates[0].expected, base); assert.strictEqual(s.cloud.payload.players[0].score, 70);
});
t('sync (4c): conflict between read and write re-reads and decides again', async () => {
  const s = syncSetup({ cloudEditedAt: null, localMeta: { v28PendingEdit: { at: '2026-12-01T01:00:00.000Z', sharedId: SID, base: null } } });
  s.local().players[0].score = 60;
  const orig = s.g.TallyItV26Backend.updateGame; let first = true;
  s.g.TallyItV26Backend.updateGame = (id, e, u) => { if (first) { first = false; return Promise.resolve({ ok: false, error: 'conflict' }); } return orig(id, e, u); };
  const res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'synced'); assert.strictEqual(s.cloud.payload.players[0].score, 60);
});
t('sync: local-only game (no shared id) edit stays local, no cloud calls', async () => {
  const s = syncSetup({});
  s.store[0] = { ...s.store[0], sharedGameId: undefined, createdBy: undefined };
  delete s.store[0].sharedGameId;
  const d = await s.H.getGame(LID);
  const r = await s.H.commitEdit(d, edited(d.record, 9, 7));
  assert.ok(r.ok); assert.ok(!r.sync); assert.ok(!pend(s.local())); assert.strictEqual(s.net.updates.length, 0);
});

// ---- v28 follow-up 2: terminal errors and the retry cap ----
function captureWarn(s) { const warns = []; s.g.console = { ...console, warn: (...a) => warns.push(a.map(String).join(' ')) }; return warns; }
const daysAgo = (d) => new Date(Date.now() - d * 24 * 60 * 60 * 1000).toISOString();
async function editViaSheet(s, a, net) {
  const want = { ...s.net }; s.net.detail = 'offline';            // the cloud copy fails to load when the sheet opens
  await s.H.open(LID);
  s.net.detail = (net && net.detail) || want.detail; s.net.update = (net && net.update) || want.update;
  const d = s.H._state().data;
  const r = await s.H.commitEdit(d, edited(d.record, a, 7));
  s.H._state().data = r.data;
  return r;
}
t('cap: invalid_payload is terminal -> flag cleared, local edit kept, console.warn, nothing shown, never resent', async () => {
  const s = syncSetup({ detail: 'ok', update: 'invalid_payload' });
  const warns = captureWarn(s);
  const r = await editViaSheet(s, 31);
  const res = await r.sync;
  assert.strictEqual(res.status, 'dropped'); assert.strictEqual(res.error, 'invalid_payload');
  assert.ok(!pend(s.local()), 'pending flag cleared'); assert.strictEqual(s.local().players[0].score, 31, 'local edit kept');
  assert.strictEqual(s.local().meta.v28SyncDropped.reason, 'invalid_payload');
  assert.strictEqual(warns.length, 1); assert.ok(/not synced/.test(warns[0]));
  const v = s.H._state().data; assert.strictEqual(v.notice, ''); assert.strictEqual(v.pending, false); assert.strictEqual(v.canEdit, true);
  const n = s.net.updates.length;
  await s.H.syncPendingAll(true); s.H.decorate(); await tick(20);
  assert.strictEqual(s.net.updates.length, n, 'not resent on later loads');
});
t('cap: invalid_input (server-side payload check) is terminal too', async () => {
  const s = syncSetup({ detail: 'ok', update: 'invalid_input' }); captureWarn(s);
  const res = await (await editViaSheet(s, 32)).sync;
  assert.strictEqual(res.status, 'dropped'); assert.ok(!pend(s.local())); assert.strictEqual(s.local().players[0].score, 32);
});
t('cap: not_found is terminal -> flag cleared, local edit kept, console.warn, never resent', async () => {
  const s = syncSetup({ detail: 'not_found', update: 'not_found' });
  const warns = captureWarn(s);
  const r = await editViaSheet(s, 33);
  const res = await r.sync;
  assert.strictEqual(res.status, 'dropped'); assert.strictEqual(res.error, 'not_found');
  assert.ok(!pend(s.local())); assert.strictEqual(s.local().players[0].score, 33); assert.strictEqual(warns.length, 1);
  assert.strictEqual(s.H._state().data.notice, ''); assert.strictEqual(s.H._state().data.canEdit, true);
  const n = s.net.updates.length;
  await s.H.syncPendingAll(true);
  assert.strictEqual(s.net.updates.length, n);
});
t('cap: offline retries stop after 20 failed attempts (counted on the record), then terminal', async () => {
  const s = syncSetup({ detail: 'offline' });
  const warns = captureWarn(s);
  const r = await editViaSheet(s, 34);
  let res = await r.sync;
  assert.strictEqual(res.status, 'pending', JSON.stringify(res)); assert.strictEqual(pend(s.local()).tries, 1, JSON.stringify(pend(s.local())));
  for (let i = 2; i < 20; i++) { res = await s.H.syncPending(LID); assert.strictEqual(res.status, 'pending'); assert.strictEqual(pend(s.local()).tries, i); }
  assert.strictEqual(warns.length, 0);
  res = await s.H.syncPending(LID); // 20th failure
  assert.strictEqual(res.status, 'dropped'); assert.strictEqual(res.error, 'max_retries');
  assert.ok(!pend(s.local())); assert.strictEqual(s.local().players[0].score, 34); assert.strictEqual(warns.length, 1);
  assert.strictEqual(s.local().meta.v28SyncDropped.tries, 20);
  s.net.detail = 'ok';
  await s.H.syncPendingAll(true);
  assert.strictEqual(s.net.updates.length, 0, 'not resent after the cap');
});
t('cap: an edit older than 7 days is dropped without any network call; a 6-day-old one still retries', async () => {
  let s = syncSetup({ detail: 'ok', localMeta: { v28PendingEdit: { at: daysAgo(7.01), sharedId: SID, base: null, tries: 3 } } });
  const warns = captureWarn(s);
  s.local().players[0].score = 35;
  let calls = 0; const gd = s.g.TallyItV26Backend.getGameDetail; s.g.TallyItV26Backend.getGameDetail = (...a) => { calls++; return gd(...a); };
  let res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'dropped'); assert.strictEqual(res.error, 'expired'); assert.strictEqual(calls, 0); assert.strictEqual(s.net.updates.length, 0);
  assert.ok(!pend(s.local())); assert.strictEqual(s.local().players[0].score, 35); assert.strictEqual(warns.length, 1);
  s = syncSetup({ detail: 'offline', localMeta: { v28PendingEdit: { at: daysAgo(6), sharedId: SID, base: null, tries: 3 } } });
  captureWarn(s);
  res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'pending'); assert.strictEqual(pend(s.local()).tries, 4);
  s.net.detail = 'ok';
  res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'synced'); assert.ok(!pend(s.local()));
});
t('cap: a new edit after a dropped one starts a fresh pending sync with its own count', async () => {
  const s = syncSetup({ detail: 'offline', localMeta: { v28SyncDropped: { reason: 'max_retries' } } });
  captureWarn(s);
  const r = await editViaSheet(s, 36);
  await r.sync;
  assert.strictEqual(pend(s.local()).tries, 1);
  s.net.detail = 'ok';
  const res = await s.H.syncPending(LID);
  assert.strictEqual(res.status, 'synced'); assert.ok(!JSON.stringify(s.cloud.payload).includes('v28SyncDropped'), 'flags never uploaded');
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
