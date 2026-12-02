/* TallyIt auto-update (v31): the open app checks for a new build when it opens and every time it comes back to the front,
   and applies it with one automatic reload, but only when it is safe: idle, on a browse screen, no sheet or text box open.
   Never touches localStorage keys the app owns. Loop guard state lives in sessionStorage under tt_au_guard.
   Pure decision logic (isSafe, guard) is unit-tested in Node (v3/tests/auto_update_tests.js). */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TallyItAutoUpdate = api;
})(typeof window !== 'undefined' ? window : globalThis, function (global) {
  'use strict';
  const MIN_CHECK_GAP_MS = 30 * 1000;        // throttle for resume/focus/online triggered checks
  const PERIODIC_MS = 15 * 60 * 1000;        // while the app stays in front
  const POLL_MS = 3000;                      // retry cadence while an update is waiting
  const IDLE_MS = 4000;                      // no touch/key for this long before an automatic reload
  const SW_ASK_MS = 1500;                    // how long to wait for the worker to name its build
  const GUARD_KEY = 'tt_au_guard';
  const GUARD_TTL_MS = 30 * 60 * 1000;       // forget old reload records
  const GUARD_MAX = 2;                       // automatic reloads per session window, any target
  // Policy: a game parked on Home (saved in "In Progress") does not block the reload, because the app already lands on Home with
  // a Resume banner on every launch and every action is saved as it happens. Set true to block while ANY game is open.
  const BLOCK_ON_PARKED_GAMES = false;

  /* ---------- pure logic ---------- */
  // snap: { visible, online, ready, view, setupStep, overlay, editing, unsavedText, authUrl, pendingSync, parkedGames, sinceInteractionMs }
  function isSafe(snap, opts) {
    const idleMs = (opts && opts.idleMs != null) ? opts.idleMs : IDLE_MS;
    if (!snap) return { safe: false, reason: 'no-snapshot' };
    if (!snap.visible) return { safe: false, reason: 'hidden' };
    if (!snap.ready) return { safe: false, reason: 'app-not-ready' };
    if (snap.view === 'view-active') return { safe: false, reason: 'game-in-play' };
    if (snap.view === 'view-new' && snap.setupStep === 'setup') return { safe: false, reason: 'game-setup' };
    if (snap.overlay) return { safe: false, reason: 'sheet-open' };
    if (snap.editing) return { safe: false, reason: 'typing' };
    if (snap.unsavedText) return { safe: false, reason: 'unsaved-text' };
    if (snap.authUrl) return { safe: false, reason: 'sign-in-link' };
    if (snap.online && snap.pendingSync > 0) return { safe: false, reason: 'syncing' };
    if (BLOCK_ON_PARKED_GAMES && snap.parkedGames > 0) return { safe: false, reason: 'game-parked' };
    if (!(snap.sinceInteractionMs >= idleMs)) return { safe: false, reason: 'recent-touch' };
    return { safe: true, reason: 'idle' };
  }
  function readGuard(store, now) {
    let g = null;
    try { g = JSON.parse(store.getItem(GUARD_KEY) || 'null'); } catch (_) { g = null; }
    if (!g || !Array.isArray(g.r)) g = { r: [] };
    g.r = g.r.filter((x) => x && now - x.t < GUARD_TTL_MS);
    return g;
  }
  // true when an automatic reload toward `target` is allowed: never twice for the same target, and never more than GUARD_MAX in the window
  function guardAllows(store, target, now) {
    if (!store) return false; // no storage means no way to prove we are not looping: do not auto reload
    const g = readGuard(store, now);
    if (g.r.length >= GUARD_MAX) return false;
    if (g.r.some((x) => x.b === String(target))) return false;
    return true;
  }
  function guardRecord(store, target, now) {
    const g = readGuard(store, now);
    g.r.push({ b: String(target), t: now });
    store.setItem(GUARD_KEY, JSON.stringify(g));
  }

  /* ---------- controller (all side effects injected, so Node can test it) ---------- */
  // d: { now(), snapshot(), reload(), storage, pageBuild, askWorkerBuild(): Promise<string|null>, updateRegistration(): Promise,
  //      setInterval, clearInterval, onChange(state) }
  function createController(d) {
    const st = { pending: false, target: null, lastCheck: -Infinity, reason: '', reloaded: false, hadController: !!d.hadController, checks: 0 };
    let timer = null;
    const emit = () => { try { d.onChange && d.onChange({ pending: st.pending, target: st.target, reason: st.reason, build: d.pageBuild }); } catch (_) {} };
    function mark(target) {
      if (st.reloaded) return;
      if (target && d.pageBuild && target === d.pageBuild) { st.pending = false; st.target = null; stopPoll(); emit(); return; }
      st.pending = true; st.target = target || 'unknown';
      startPoll(); emit();
    }
    function startPoll() { if (!timer && d.setInterval) timer = d.setInterval(() => { tryApply(); }, POLL_MS); }
    function stopPoll() { if (timer && d.clearInterval) d.clearInterval(timer); timer = null; }
    // A new worker that finished installing but is still "waiting" (skipWaiting can be lost when two update jobs overlap) is told to take over.
    function activate() { try { if (d.activateWaiting) d.activateWaiting(); } catch (_) {} }
    async function verify() {
      let b = null;
      try { b = await d.askWorkerBuild(); } catch (_) { b = null; }
      if (b && d.pageBuild && b !== d.pageBuild) mark(b);
      return b;
    }
    async function check(force) {
      const t = d.now();
      if (!force && t - st.lastCheck < MIN_CHECK_GAP_MS) return 'throttled';
      st.lastCheck = t; st.checks++;
      try { await d.updateRegistration(); } catch (_) {}
      activate();
      await verify();
      tryApply();
      return 'checked';
    }
    // The browser installed and activated a new worker while this page was open.
    async function onControllerChange() {
      if (!st.hadController) { st.hadController = true; return 'first-install'; }
      const b = await verify();
      if (!b) mark('controller-change');
      tryApply();
      return 'changed';
    }
    function tryApply() {
      if (!st.pending || st.reloaded) return 'none';
      const s = isSafe(d.snapshot());
      st.reason = s.reason;
      if (!s.safe) { emit(); return 'deferred:' + s.reason; }
      const t = d.now();
      if (!guardAllows(d.storage, st.target, t)) { st.reason = 'guard'; emit(); return 'guard'; }
      try { guardRecord(d.storage, st.target, t); } catch (_) { st.reason = 'guard'; return 'guard'; }
      st.reloaded = true; stopPoll(); d.reload();
      return 'reloaded';
    }
    return { state: st, check, onControllerChange, tryApply, mark, verify, activate };
  }

  /* ---------- browser wiring ---------- */
  const OVERLAY_SEL = '[role="dialog"],[role="menu"],[aria-modal="true"],dialog[open],[class*="modal"],[class*="sheet"],[class*="backdrop"],[class*="popover"],[id*="modal"],[id*="sheet"],[id*="popover"]';
  const TEXT_TYPES = /^(text|email|search|tel|url|password|number|date|time|datetime-local)$/i;
  function shown(e, w) {
    try {
      if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    } catch (_) { return false; }
  }
  function takeSnapshot(w, lastInteraction) {
    const doc = w.document, nav = w.navigator, snap = {};
    snap.visible = doc.visibilityState === 'visible';
    snap.online = nav.onLine !== false;
    const ST = w.ScoreTracker;
    snap.ready = !!(ST && typeof ST.getSetup === 'function' && doc.getElementById('app-shell'));
    const v = doc.querySelector('#app-shell .view.active');
    snap.view = v ? v.id : '';
    try { snap.setupStep = ST.getSetup().step; } catch (_) { snap.setupStep = ''; }
    try { const s = ST.getState(); snap.pendingSync = (s.pendingSync || []).length; } catch (_) { snap.pendingSync = 0; }
    try { snap.parkedGames = (ST.listOpenGames ? ST.listOpenGames() : []).length; } catch (_) { snap.parkedGames = 0; }
    snap.overlay = false;
    for (const e of doc.querySelectorAll(OVERLAY_SEL)) { if (shown(e, w)) { snap.overlay = true; break; } }
    if (!snap.overlay) { // any big fixed panel that is not the bottom nav or the header
      const vw = w.innerWidth, vh = w.innerHeight;
      for (const e of doc.querySelectorAll('body *')) {
        if (e.id === 'bottom-nav' || e.closest('#bottom-nav,header,#tt-build-stamp')) continue;
        const cs = w.getComputedStyle(e);
        if (cs.position !== 'fixed' || !shown(e, w)) continue;
        const r = e.getBoundingClientRect();
        if (r.width * r.height >= 0.25 * vw * vh && r.height > 60) { snap.overlay = true; break; }
      }
    }
    const ae = doc.activeElement;
    snap.editing = !!(ae && ae !== doc.body && (/^(textarea|select)$/i.test(ae.tagName) || ae.isContentEditable ||
      (/^input$/i.test(ae.tagName) && !/^(checkbox|radio|button|submit|range|file|color)$/i.test(ae.type || ''))));
    snap.unsavedText = false;
    for (const e of doc.querySelectorAll('input,textarea')) {
      if (e.readOnly || e.disabled) continue;
      if (/^input$/i.test(e.tagName) && !TEXT_TYPES.test(e.type || 'text')) continue;
      if (e.value && e.value.length && shown(e, w)) { snap.unsavedText = true; break; }
    }
    const loc = w.location;
    snap.authUrl = /access_token|refresh_token|[?&#](code|claim|addFriend|add_friend)=|type=(magiclink|recovery|signup)/i.test((loc.search || '') + (loc.hash || ''));
    snap.sinceInteractionMs = lastInteraction ? Date.now() - lastInteraction : Infinity;
    return snap;
  }
  function pageBuildOf(doc) {
    const m = doc.querySelector('meta[name="score-tracker-build"]');
    return m ? m.getAttribute('content') : '';
  }
  function stampText(build, pending) { return 'Build ' + build + (pending ? '. Update ready: applies when you are idle.' : ''); }
  function renderStamp(doc, state) {
    const el = doc.getElementById('tt-build-stamp');
    if (el) { el.textContent = stampText(state.build, state.pending); el.setAttribute('data-update', state.pending ? 'ready' : 'none'); }
  }

  function start(w) {
    w = w || global;
    if (!w.document || !w.navigator) return null;
    const doc = w.document, nav = w.navigator;
    let lastInteraction = 0;
    const touch = () => { lastInteraction = Date.now(); };
    ['pointerdown', 'touchstart', 'keydown', 'input', 'wheel'].forEach((ev) => doc.addEventListener(ev, touch, { capture: true, passive: true }));
    let store = null;
    try { store = w.sessionStorage; store.getItem(GUARD_KEY); } catch (_) { store = null; }
    const build = pageBuildOf(doc);
    renderStamp(doc, { build, pending: false });
    if (!('serviceWorker' in nav)) return null;
    const sw = nav.serviceWorker;
    let reg = null;
    const ctl = createController({
      now: () => Date.now(), snapshot: () => takeSnapshot(w, lastInteraction), reload: () => w.location.reload(), storage: store, pageBuild: build,
      hadController: !!sw.controller,
      askWorkerBuild: () => new Promise((res) => {
        const target = sw.controller || (reg && (reg.active || reg.waiting));
        if (!target) return res(null);
        const ch = new MessageChannel(); const t = setTimeout(() => res(null), SW_ASK_MS);
        ch.port1.onmessage = (e) => { clearTimeout(t); res(e.data && e.data.build ? e.data.build : null); };
        try { target.postMessage({ type: 'GET_BUILD' }, [ch.port2]); } catch (_) { clearTimeout(t); res(null); }
      }),
      updateRegistration: () => (reg ? reg.update() : Promise.resolve()),
      activateWaiting: () => { if (reg && reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' }); },
      setInterval: (f, ms) => w.setInterval(f, ms), clearInterval: (id) => w.clearInterval(id),
      onChange: (s) => renderStamp(doc, s)
    });
    sw.addEventListener('controllerchange', () => { ctl.onControllerChange(); });
    // After any check, keep nudging for 30s: a worker that finishes installing but sits in "waiting" is told to take over (the update job can start before this page is listening).
    let nudge = null;
    const watchWaiting = () => {
      if (nudge) return; let n = 0;
      nudge = w.setInterval(() => { ctl.activate(); if (++n >= 15) { w.clearInterval(nudge); nudge = null; } }, 2000);
    };
    const go = () => {
      sw.register('sw.js', { updateViaCache: 'none' }).then((r) => {
        reg = r; ctl.activate();
        r.addEventListener('updatefound', () => {
          const nw = r.installing; if (!nw) return;
          nw.addEventListener('statechange', () => { if (nw.state === 'installed') ctl.activate(); });
        });
        watchWaiting(); ctl.check(true);
      }).catch(() => {});
    };
    if (doc.readyState === 'complete') go(); else w.addEventListener('load', go);
    const soft = () => { if (doc.visibilityState === 'visible') { ctl.check(false); watchWaiting(); ctl.tryApply(); } };
    doc.addEventListener('visibilitychange', soft);
    w.addEventListener('pageshow', soft);
    w.addEventListener('focus', soft);
    w.addEventListener('online', () => ctl.check(false));
    w.setInterval(() => { if (doc.visibilityState === 'visible') { ctl.check(true); watchWaiting(); } }, PERIODIC_MS);
    const api = { controller: ctl, snapshot: () => takeSnapshot(w, lastInteraction), build };
    global.TallyItAutoUpdateRuntime = api;
    return api;
  }

  const api = { isSafe, guardAllows, guardRecord, createController, takeSnapshot, start, stampText, GUARD_KEY, GUARD_MAX, IDLE_MS, MIN_CHECK_GAP_MS, BLOCK_ON_PARKED_GAMES };
  if (typeof document !== 'undefined' && typeof module === 'undefined') { try { start(global); } catch (_) {} }
  return api;
});
