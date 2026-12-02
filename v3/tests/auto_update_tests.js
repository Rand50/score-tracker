// v31 auto-update: pure decision logic + controller (all side effects faked). Run: node v3/tests/auto_update_tests.js
const assert = require('assert');
const AU = require('../auto_update.js');
let pass = 0, fail = 0;
const pending = [];
function t(name, fn) { pending.push([name, fn]); }
const mem = () => { const m = {}; return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, _m: m }; };
const idle = (o) => Object.assign({ visible: true, online: true, ready: true, view: 'view-new', setupStep: 'choose', overlay: false, editing: false, unsavedText: false,
  authUrl: false, pendingSync: 0, parkedGames: 0, sinceInteractionMs: 60000 }, o || {});
const NEW = 'v31-auto-update-2026-12-02', OLD = 'v30-account-deletion-2026-12-02';

function rig(over) {
  const clock = { t: 1000000 }; const store = mem(); const log = { reloads: 0, timers: [], updates: 0, changes: [] };
  const o = Object.assign({ snap: idle(), worker: NEW }, over || {});
  const d = {
    now: () => clock.t, snapshot: () => o.snap, reload: () => { log.reloads++; }, storage: store, pageBuild: OLD, hadController: true,
    askWorkerBuild: async () => o.worker, updateRegistration: async () => { log.updates++; },
    setInterval: (f, ms) => { const h = { f, ms }; log.timers.push(h); return h; }, clearInterval: (h) => { log.timers = log.timers.filter((x) => x !== h); },
    onChange: (s) => log.changes.push(s)
  };
  return { c: AU.createController(d), clock, store, log, o };
}

t('isSafe: Home idle is safe', () => assert.strictEqual(AU.isSafe(idle()).safe, true));
t('isSafe: every blocker blocks, with its reason', () => {
  const cases = [
    [{ view: 'view-active' }, 'game-in-play'], [{ view: 'view-new', setupStep: 'setup' }, 'game-setup'], [{ overlay: true }, 'sheet-open'],
    [{ editing: true }, 'typing'], [{ unsavedText: true }, 'unsaved-text'], [{ authUrl: true }, 'sign-in-link'], [{ pendingSync: 2 }, 'syncing'],
    [{ visible: false }, 'hidden'], [{ ready: false }, 'app-not-ready'], [{ sinceInteractionMs: 1000 }, 'recent-touch']
  ];
  for (const [o, why] of cases) { const r = AU.isSafe(idle(o)); assert.strictEqual(r.safe, false, why); assert.strictEqual(r.reason, why); }
});
t('isSafe: pending sync does not block while offline (an update cannot arrive offline anyway)', () => assert.strictEqual(AU.isSafe(idle({ online: false, pendingSync: 3 })).safe, true));
t('isSafe: History, Friends and Home are all safe views', () => { for (const v of ['view-history', 'view-social', 'view-new', 'view-home']) assert.strictEqual(AU.isSafe(idle({ view: v })).safe, true, v); });
t('isSafe: a game parked on Home does not block (policy constant) and the policy is documented', () => { assert.strictEqual(AU.BLOCK_ON_PARKED_GAMES, false); assert.strictEqual(AU.isSafe(idle({ parkedGames: 2 })).safe, true); });
t('isSafe: missing snapshot is unsafe', () => assert.strictEqual(AU.isSafe(null).safe, false));

t('guard: refuses without storage, allows first, refuses same target twice, caps at GUARD_MAX, expires', () => {
  assert.strictEqual(AU.guardAllows(null, 'a', 1), false);
  const s = mem();
  assert.strictEqual(AU.guardAllows(s, 'a', 1000), true); AU.guardRecord(s, 'a', 1000);
  assert.strictEqual(AU.guardAllows(s, 'a', 2000), false);
  assert.strictEqual(AU.guardAllows(s, 'b', 2000), true); AU.guardRecord(s, 'b', 2000);
  assert.strictEqual(AU.guardAllows(s, 'c', 3000), false, 'cap');
  assert.strictEqual(AU.guardAllows(s, 'c', 1000 + 31 * 60 * 1000), true, 'old records expire');
});
t('guard: corrupt storage value is treated as empty, never throws', () => { const s = mem(); s.setItem(AU.GUARD_KEY, '{nope'); assert.strictEqual(AU.guardAllows(s, 'x', 5), true); s.setItem(AU.GUARD_KEY, '{"r":7}'); assert.strictEqual(AU.guardAllows(s, 'x', 5), true); });

t('controller: new worker build seen while idle -> exactly one reload, guard recorded', async () => {
  const r = rig(); await r.c.check(true);
  assert.strictEqual(r.log.updates, 1); assert.strictEqual(r.log.reloads, 1); assert.ok(r.store._m[AU.GUARD_KEY].includes(NEW));
  r.c.tryApply(); r.c.tryApply(); assert.strictEqual(r.log.reloads, 1, 'no second reload');
});
t('controller: same build -> nothing pending, no reload', async () => { const r = rig({ worker: OLD }); await r.c.check(true); assert.strictEqual(r.log.reloads, 0); assert.strictEqual(r.c.state.pending, false); });
t('controller: worker silent (old worker without GET_BUILD) -> no pending from check', async () => { const r = rig({ worker: null }); await r.c.check(true); assert.strictEqual(r.c.state.pending, false); assert.strictEqual(r.log.reloads, 0); });
t('controller: mid-game defers, keeps polling, reloads once when the player leaves the game', async () => {
  const r = rig({ snap: idle({ view: 'view-active' }) }); await r.c.check(true);
  assert.strictEqual(r.log.reloads, 0); assert.strictEqual(r.c.state.pending, true); assert.strictEqual(r.log.timers.length, 1);
  assert.strictEqual(r.c.tryApply(), 'deferred:game-in-play');
  r.o.snap = idle({ overlay: true }); assert.strictEqual(r.c.tryApply(), 'deferred:sheet-open');
  r.o.snap = idle({ editing: true }); assert.strictEqual(r.c.tryApply(), 'deferred:typing');
  assert.strictEqual(r.log.reloads, 0);
  r.o.snap = idle(); r.log.timers[0].f(); assert.strictEqual(r.log.reloads, 1); assert.strictEqual(r.log.timers.length, 0, 'poll stops after reload');
});
t('controller: the same target is never auto reloaded twice (reload loop guard), even across controller instances', async () => {
  const r = rig(); await r.c.check(true); assert.strictEqual(r.log.reloads, 1);
  const again = AU.createController({ now: () => r.clock.t + 5000, snapshot: () => idle(), reload: () => { r.log.reloads++; }, storage: r.store, pageBuild: OLD, hadController: true,
    askWorkerBuild: async () => NEW, updateRegistration: async () => {}, setInterval: () => 1, clearInterval: () => {} });
  await again.check(true); assert.strictEqual(r.log.reloads, 1, 'page still reports OLD (stale) but the guard stops a loop'); assert.strictEqual(again.state.reason, 'guard');
});
t('controller: no sessionStorage -> never auto reloads', async () => { const r = rig(); const c = AU.createController({ now: () => 1, snapshot: () => idle(), reload: () => { r.log.reloads++; }, storage: null, pageBuild: OLD, hadController: true,
  askWorkerBuild: async () => NEW, updateRegistration: async () => {}, setInterval: () => 1, clearInterval: () => {} }); await c.check(true); assert.strictEqual(r.log.reloads, 0); });
t('controller: resume/focus checks are throttled to one per 30s, forced checks are not', async () => {
  const r = rig({ worker: OLD }); await r.c.check(true); assert.strictEqual(await r.c.check(false), 'throttled');
  r.clock.t += 29000; assert.strictEqual(await r.c.check(false), 'throttled'); assert.strictEqual(r.log.updates, 1);
  r.clock.t += 2000; assert.strictEqual(await r.c.check(false), 'checked'); assert.strictEqual(r.log.updates, 2);
  await r.c.check(true); assert.strictEqual(r.log.updates, 3);
});
t('controller: first install (page had no controller) never reloads', async () => {
  const r = rig(); r.c.state.hadController = false; assert.strictEqual(await r.c.onControllerChange(), 'first-install'); assert.strictEqual(r.log.reloads, 0);
});
t('controller: controllerchange with a named build reloads when idle; with a silent worker it still marks pending', async () => {
  let r = rig(); assert.strictEqual(await r.c.onControllerChange(), 'changed'); assert.strictEqual(r.log.reloads, 1);
  r = rig({ worker: null }); await r.c.onControllerChange(); assert.strictEqual(r.c.state.target, 'controller-change'); assert.strictEqual(r.log.reloads, 1);
});
t('controller: when the page build catches up, a pending update clears and the stamp state reports it', async () => {
  const r = rig({ snap: idle({ overlay: true }) }); await r.c.check(true); assert.strictEqual(r.c.state.pending, true);
  assert.ok(r.log.changes.some((s) => s.pending === true && s.target === NEW));
  r.c.mark(OLD); assert.strictEqual(r.c.state.pending, false); assert.strictEqual(r.log.timers.length, 0);
});
t('controller: a throwing worker lookup or update call never throws out of check()', async () => {
  const r = rig(); const c = AU.createController({ now: () => 1, snapshot: () => idle(), reload: () => {}, storage: r.store, pageBuild: OLD, hadController: true,
    askWorkerBuild: async () => { throw new Error('x'); }, updateRegistration: async () => { throw new Error('y'); }, setInterval: () => 1, clearInterval: () => {} });
  assert.strictEqual(await c.check(true), 'checked');
});
t('controller: a worker stuck in "waiting" is told to skip waiting on every check', async () => {
  const r = rig(); let sent = 0; const c = AU.createController({ now: () => 5, snapshot: () => idle(), reload: () => {}, storage: r.store, pageBuild: OLD, hadController: true,
    askWorkerBuild: async () => OLD, updateRegistration: async () => {}, activateWaiting: () => { sent++; }, setInterval: () => 1, clearInterval: () => {} });
  await c.check(true); assert.strictEqual(sent, 1); c.activate(); assert.strictEqual(sent, 2);
  const c2 = AU.createController({ now: () => 5, snapshot: () => idle(), reload: () => {}, storage: r.store, pageBuild: OLD, hadController: true, activateWaiting: () => { throw new Error('x'); },
    askWorkerBuild: async () => OLD, updateRegistration: async () => {}, setInterval: () => 1, clearInterval: () => {} });
  assert.strictEqual(await c2.check(true), 'checked', 'a throwing activateWaiting never breaks the check');
});
t('stamp text: names the build, and says so when an update is waiting', () => {
  assert.strictEqual(AU.stampText(NEW, false), 'Build ' + NEW); assert.ok(/Update ready/.test(AU.stampText(NEW, true)));
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(AU.stampText(NEW, true)), 'no emoji');
});

(async () => {
  for (const [name, fn] of pending) { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '-', e.message); } }
  console.log(pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
