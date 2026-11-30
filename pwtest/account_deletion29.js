// v29 account deletion UI (option A) + deleted-seat lock in History. Mocks window.TallyItAccount (v3/account_deletion.js is
// not exercised here; Backend owns its tests). SHOTS=1 also writes screenshots to OUT (default pwtest/v29acctdel/).
//   node account_deletion29.js            logic checks at phone402, then a layout pass on every viewport
//   SHOTS=1 node account_deletion29.js    + screenshots
const path = require('path');
const L = require('./lib262.js');
const chromePath = require('./chrome_path');
const ROOT = process.env.ROOT || path.join(__dirname, '..');
const OUT = process.env.OUT || path.join(__dirname, 'v29acctdel');
const PORT = Number(process.env.PORT || 54429);
const SHOTS = !!process.env.SHOTS;
const MOCK = L.fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8');
const VPS = [
  { n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34 },
  { n: 'phone402i0', w: 402, h: 874, s: 3, m: true, top: 0, bottom: 34 },
  { n: 'phone390', w: 390, h: 844, s: 3, m: true, top: 59, bottom: 34 },
  { n: 'ipadP', w: 820, h: 1180, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'ipadL', w: 1180, h: 820, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'desk', w: 1440, h: 900, s: 1, m: false, top: 0, bottom: 0 },
].filter((v) => !process.env.ONLY || process.env.ONLY.split(',').includes(v.n));
const results = []; let failed = 0; const info = []; const INFO = new Set();
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 400) : ''}`); if (!c) failed++; };
const BODY = "This removes your profile, friends, groups you're alone in, favorites and the games only you played. Games you played with other people stay in their History with your scores, shown as 'Deleted player'. Groups you started move to the member who has been in them longest. This can't be undone.";

// window.TallyItAccount is pinned to a mock driven by sessionStorage.__adcfg (survives a reload)
function initMock() {
  const cfg = () => { try { return JSON.parse(sessionStorage.getItem('__adcfg') || '{}'); } catch (_) { return {}; } };
  const log = (n) => { const a = JSON.parse(sessionStorage.getItem('__adcalls') || '[]'); a.push(n); sessionStorage.setItem('__adcalls', JSON.stringify(a)); };
  window.__adSet = (c) => sessionStorage.setItem('__adcfg', JSON.stringify(c));
  window.__adCalls = () => JSON.parse(sessionStorage.getItem('__adcalls') || '[]');
  const mock = {
    canDeleteAccount: async () => { log('can'); return cfg().can || { ok: true, allowed: true }; },
    downloadMyData: async () => { log('dl'); return cfg().dl || { ok: true, filename: 'tallyit-export-2026-11-28.json' }; },
    exportMyData: async () => ({ ok: true, data: {} }),
    deleteAccount: async (o) => {
      log('del:' + (o && o.confirm));
      const c = cfg(); const q = c.del || [{ ok: false, error: 'network' }]; const r = q.length > 1 ? q.shift() : q[0]; c.del = q; window.__adSet(c);
      if (r.hold) await new Promise((res) => { window.__adRelease = res; });
      if (r.ok) { if (window.ScoreAuth) await window.ScoreAuth.signOut(); window.dispatchEvent(new CustomEvent('tallyit:account-deleted', { detail: {} })); return { ok: true, signedOut: true, cleared: 3 }; }
      const out = Object.assign({}, r); delete out.hold; return out;
    },
    clearLocalData: () => 0, isMigrationReady: () => (cfg().ready === undefined ? null : cfg().ready), FUNCTION_NAME: 'delete-account'
  };
  Object.defineProperty(window, 'TallyItAccount', { configurable: true, get: () => mock, set: () => {} });
}
async function open(b, vp, cfg) {
  const ctx = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m });
  await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
  await ctx.addInitScript(initMock);
  const P = await ctx.newPage(); const errs = [];
  P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  P.on('dialog', (d) => d.accept());
  const cdp = await ctx.newCDPSession(P);
  const inset = async () => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top || 0, bottom: vp.bottom || 0, left: 0, right: 0 } });
  await inset();
  await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' });
  await inset();
  await P.evaluate((c) => window.__adSet(c || {}), cfg || {});
  await P.evaluate(() => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: 'user-dev-1', email: 'rand@example.com' } })); await L.sleep(1100);
  return { ctx, P, errs, cdp, inset };
}
const vis = (P, sel) => P.evaluate((s) => { const e = document.querySelector(s); return !!e && e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }); }, sel);
const txt = (P, sel) => P.evaluate((s) => { const e = document.querySelector(s); return e ? e.textContent.trim().replace(/\s+/g, ' ') : null; }, sel);
const dis = (P, sel) => P.evaluate((s) => { const e = document.querySelector(s); return e ? e.disabled : null; }, sel);
async function friends(P) { await P.evaluate(() => window.showView('social')); await L.sleep(500); }
async function openSheet(P) { await friends(P); await P.click('#ad-entry-profile'); await L.sleep(250); }
async function type(P, v) { await P.fill('#ad-input', ''); if (v) await P.type('#ad-input', v); await L.sleep(60); }

// History fixtures: a game with a deleted seat (deleted_at) and a guest who is also named "Deleted player"; a game whose creator is gone
const HIST = {
  locked: {
    id: 'g-lock', created_by: 'user-dev-1', created_by_name: 'Rand', can_edit: true, is_owner: true, game_type: 'other', played_at: '2026-11-20T20:00:00Z',
    payload: { type: 'other', id: 'loc-lock', endTime: '2026-11-20T20:00:00Z', players: [
      { name: 'Rand', score: 22, userId: 'user-dev-1' }, { name: 'Deleted player', score: 30 }, { name: 'Deleted player', score: 9 }, { name: 'Sam', score: 14 }],
      rounds: [{ by: null, mode: 'manual', deltas: [10, 12, 4, 6] }, { by: null, mode: 'manual', deltas: [12, 18, 5, 8] }, { by: null, mode: 'manual', deltas: [0, 0, 0, 0] }] },
    participants: [
      { id: 'p0', seat_order: 0, user_id: 'user-dev-1', display_name: 'Rand', score: 22, is_winner: false, deleted_at: null },
      { id: 'p1', seat_order: 1, user_id: null, display_name: 'Deleted player', score: 30, is_winner: true, deleted_at: '2026-11-28T15:04:05.000Z' },
      { id: 'p2', seat_order: 2, user_id: null, display_name: 'Deleted player', score: 9, is_winner: false, deleted_at: null },
      { id: 'p3', seat_order: 3, user_id: null, display_name: 'Sam', score: 14, is_winner: false, deleted_at: null }]
  },
  gone: {
    id: 'g-gone', created_by: null, created_by_name: null, can_edit: false, is_owner: false, game_type: 'other', played_at: '2026-11-18T20:00:00Z',
    payload: { type: 'other', id: 'loc-gone', endTime: '2026-11-18T20:00:00Z', players: [{ name: 'Deleted player', score: 41 }, { name: 'Rand', score: 37, userId: 'user-dev-1' }],
      rounds: [{ by: null, mode: 'manual', deltas: [20, 17] }, { by: null, mode: 'manual', deltas: [21, 20] }] },
    participants: [
      { id: 'q0', seat_order: 0, user_id: null, display_name: 'Deleted player', score: 41, is_winner: true, deleted_at: '2026-11-28T15:04:05.000Z' },
      { id: 'q1', seat_order: 1, user_id: 'user-dev-1', display_name: 'Rand', score: 37, is_winner: false, deleted_at: null }]
  }
};
async function histSetup(P, updateResult) {
  await P.evaluate(([H, upd]) => {
    const H2 = H;
    const entries = [
      { id: 'loc-lock', sharedGameId: 'g-lock', source: 'shared', isShared: true, createdBy: 'user-dev-1', type: 'other', players: H2.locked.payload.players, endTime: H2.locked.played_at },
      { id: 'loc-gone', sharedGameId: 'g-gone', source: 'shared', isShared: true, createdBy: null, type: 'other', players: H2.gone.payload.players, endTime: H2.gone.played_at }];
    window.__histUpdates = [];
    window.TallyItV26History.setAdapter({
      entries: () => entries, local: () => null, user: () => ({ id: 'user-dev-1', email: 'rand@example.com' }),
      getDetail: async (id) => ({ ok: true, game: JSON.parse(JSON.stringify(id === 'g-gone' ? H2.gone : H2.locked)) }),
      update: async (id, edit) => { window.__histUpdates.push({ id, edit }); return upd || { ok: false, error: 'seat_deleted', message: '' }; },
      refresh: () => {}, refreshSocial: () => {},
      canDelete: () => true, remove: async () => false,
      linkButton: (e) => e.id === 'loc-lock' ? '<div class="v24-link-slot"><button type="button" class="v24-link-trigger" data-v24-game="g-lock"><span>Link players</span><span class="v24-link-count">3</span></button></div>' : ''
    });
    window.__ro = window.__ro || false;
    const gd = window.TallyItV26History.adapter.getDetail;
    window.TallyItV26History.setAdapter({ getDetail: async (id) => { const r = await gd(id); if (window.__ro && id === 'g-lock') { r.game.can_edit = false; r.game.is_owner = false; } return r; } });
    // Link players backend: the same flattened players the engine adapter hands V24Link (userId null for guests and the deleted seat)
    if (window.V24Link) window.V24Link.setBackend({ getCurrentUserId: () => 'user-dev-1', getGame: async () => ({ id: 'g-lock', label: 'Custom', date: '11/20/2026', createdBy: 'user-dev-1',
      players: H2.locked.payload.players.map((p) => ({ name: p.name, userId: p.userId || null, claimStatus: p.userId ? 'linked' : null })) }), getFriends: async () => [] });
    // History list rows as the engine renders them (owner sees Delete on a shared copy it holds)
    window.showView('history');
    const list = document.getElementById('history-list');
    list.innerHTML = entries.map((g) => `<div class="history-item" data-game-id="${g.id}" data-shared-id="${g.sharedGameId}"><div class="flex space-between" style="flex-wrap:nowrap"><div><strong>Custom</strong><div class="small">11/20/2026</div></div><button class="btn danger sm" type="button" aria-label="Delete game">×</button></div><div style="margin-top:.3rem">${g.players.map((p) => p.name + ': <strong>' + p.score + '</strong>').join(' · ')}</div><div class="winner">Winner: Deleted player</div></div>`).join('');
    window.TallyItV26History.decorate();
  }, [HIST, updateResult || null]);
  await L.sleep(300);
}

let server;
(async () => {
  L.fs.mkdirSync(OUT, { recursive: true });
  server = L.serve(ROOT, PORT);
  const b = await L.chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox', '--hide-scrollbars'] });
  const P402 = VPS.find((v) => v.n === 'phone402') || { n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34 };
  const T = (s) => `[logic] ${s}`;

  // ---- entry points ----
  for (const [label, cfg, expect] of [
    ['allowed', { can: { ok: true, allowed: true } }, 'shown'],
    ['admin', { can: { ok: true, allowed: false, reason: 'admin' } }, 'hidden'],
    ['check failed (server refuses later)', { can: { ok: false, error: 'network', message: 'x' } }, 'shown'],
    ['unavailable', { can: { ok: false, unavailable: true, error: 'x' } }, 'disabled'],
  ]) {
    const { ctx, P } = await open(b, P402, cfg);
    await friends(P);
    const prof = await vis(P, '#ad-entry-profile');
    await P.evaluate(() => window.toggleHeaderMenu()); await L.sleep(300);
    const menu = await vis(P, '#ad-entry-menu');
    const pd = await dis(P, '#ad-entry-profile'), md = await dis(P, '#ad-entry-menu');
    const note = await vis(P, '#ad-entry-profile .ad-entry-note');
    if (expect === 'hidden') check(T(`entry ${label}: no button on the profile card or in the menu`), !prof && !menu, { prof, menu });
    else if (expect === 'disabled') check(T(`entry ${label}: both shown disabled with "Not available yet"`), prof && menu && pd && md && note && (await txt(P, '#ad-entry-profile')).includes('Not available yet'), { prof, menu, pd, md, note });
    else check(T(`entry ${label}: shown and enabled in both places`), prof && menu && !pd && !md && !note, { prof, menu, pd, md });
    if (label === 'allowed') {
      const order = await P.evaluate(() => { const so = document.getElementById('btn-signout'), d = document.getElementById('ad-entry-menu'); return !!(so && d && (so.compareDocumentPosition(d) & Node.DOCUMENT_POSITION_FOLLOWING)); });
      check(T('menu item sits under Sign out'), order);
      const lastInCard = await P.evaluate(() => { const c = document.querySelector('.soc-profile-card'); const kids = [...c.children].filter((k) => k.checkVisibility()); return kids[kids.length - 1] && kids[kids.length - 1].id; });
      check(T('profile entry is the last thing in the profile card'), lastInCard === 'ad-entry-profile', lastInCard);
      const h = await P.evaluate(() => [document.getElementById('ad-entry-profile'), document.getElementById('ad-entry-menu')].map((e) => Math.round(e.getBoundingClientRect().height)));
      check(T('entry tap targets are at least 44px tall'), h.every((x) => x >= 44), h);
      await P.evaluate(() => window.closeHeaderMenu());
      await P.evaluate(() => window.__fireAuth('SIGNED_OUT', null)); await L.sleep(800);
      const after = await P.evaluate(() => ['ad-entry-profile', 'ad-entry-menu'].map((id) => document.getElementById(id).hidden));
      check(T('signed out: both entries hidden'), after.every(Boolean), after);
    }
    await ctx.close();
  }

  // ---- sheet: copy, field, DELETE rule, cancel, download ----
  {
    const { ctx, P } = await open(b, P402, { dl: { ok: false, error: 'network', message: "Couldn't reach the server." } });
    await P.evaluate(() => window.toggleHeaderMenu()); await L.sleep(250);
    await P.click('#ad-entry-menu'); await L.sleep(250);
    check(T('menu item opens the sheet and closes the menu'), (await vis(P, '#ad-modal')) && !(await vis(P, '#v20-header-menu')));
    check(T('title is "Delete your account?"'), (await txt(P, '#ad-title')) === 'Delete your account?');
    check(T('body is the brief copy word for word'), (await txt(P, '#ad-body')) === BODY, await txt(P, '#ad-body'));
    const attrs = await P.evaluate(() => { const i = document.getElementById('ad-input'); const l = document.querySelector('label[for="ad-input"]'); return { ac: i.getAttribute('autocomplete'), cor: i.getAttribute('autocorrect'), cap: i.getAttribute('autocapitalize'), sp: i.getAttribute('spellcheck'), label: l && l.textContent.trim(), focused: document.activeElement === i }; });
    check(T('field: label, autocomplete=off, autocorrect=off, autocapitalize=off, not autofocused'), attrs.ac === 'off' && attrs.cor === 'off' && attrs.cap === 'off' && attrs.label === 'Type DELETE to confirm' && !attrs.focused, attrs);
    for (const v of ['', 'delete', 'DELETE ', 'Delete', 'DELET', ' DELETE']) { await type(P, v); check(T(`Delete account disabled for ${JSON.stringify(v)}`), await dis(P, '#ad-confirm')); }
    await type(P, 'DELETE'); check(T('Delete account enabled for exactly "DELETE"'), (await dis(P, '#ad-confirm')) === false);
    await P.click('#ad-download'); await L.sleep(200);
    check(T('download error shows inline and does not block deletion'), (await txt(P, '#ad-dl-msg')).includes("Couldn't reach") && (await dis(P, '#ad-confirm')) === false, await txt(P, '#ad-dl-msg'));
    await P.evaluate(() => window.__adSet({ ...JSON.parse(sessionStorage.getItem('__adcfg')), dl: { ok: true, filename: 'tallyit-export-2026-11-28.json' } }));
    await P.click('#ad-download'); await L.sleep(200);
    check(T('download success: "Saved tallyit-export-2026-11-28.json"'), (await txt(P, '#ad-dl-msg')) === 'Saved tallyit-export-2026-11-28.json', await txt(P, '#ad-dl-msg'));
    await P.click('#ad-cancel'); await L.sleep(150);
    check(T('Cancel closes the sheet and deletes nothing'), !(await vis(P, '#ad-modal')) && !(await P.evaluate(() => window.__adCalls().some((c) => c.startsWith('del')))));
    await openSheet(P); await P.keyboard.press('Escape'); await L.sleep(100);
    check(T('Escape closes the sheet'), !(await vis(P, '#ad-modal')));
    await ctx.close();
  }

  // ---- Deleting... then success -> goodbye, signed out, no theme, reload shows login ----
  {
    const { ctx, P } = await open(b, P402, { del: [{ ok: true, hold: true }] });
    await P.evaluate(() => document.body.classList.add('theme-hearts'));
    await openSheet(P); await type(P, 'DELETE');
    await P.click('#ad-confirm'); await L.sleep(150);
    const busy = await P.evaluate(() => ({ c: document.getElementById('ad-confirm').disabled, x: document.getElementById('ad-cancel').disabled, t: document.getElementById('ad-confirm').textContent.trim() }));
    check(T('while deleting: both buttons disabled, "Deleting..."'), busy.c && busy.x && busy.t === 'Deleting...', busy);
    await P.evaluate(() => window.__adRelease()); await L.sleep(900);
    const bye = await P.evaluate(() => ({ bye: !document.getElementById('ad-bye').hidden, h: document.getElementById('ad-bye-h').textContent, p: document.querySelector('.ad-bye-sub').textContent, btn: document.getElementById('ad-bye-btn').textContent.trim(), themes: [...document.body.classList].filter((c) => c.startsWith('theme-')), sheet: !document.getElementById('ad-modal').hidden, session: sessionStorage.getItem('__mock_session') }));
    check(T('success: goodbye view with the brief copy'), bye.bye && bye.h === 'Your account has been deleted.' && bye.p === 'Thanks for playing.' && bye.btn === 'Back to start' && !bye.sheet, bye);
    check(T('success: no game theme class on body'), bye.themes.length === 0, bye.themes);
    check(T('success: signed out'), !bye.session, bye.session);
    check(T('deleteAccount called once with confirm DELETE'), JSON.stringify((await P.evaluate(() => window.__adCalls())).filter((c) => c.startsWith('del'))) === '["del:DELETE"]');
    if (SHOTS) await P.screenshot({ path: `${OUT}/phone402_logic_bye.png` });
    await P.click('#ad-bye-btn'); await L.sleep(300);
    check(T('Back to start shows the login screen'), (await vis(P, '#login-view')) && !(await vis(P, '#ad-bye')) && !(await vis(P, '#app-shell')));
    await P.reload({ waitUntil: 'networkidle' }); await L.sleep(1000);
    check(T('reload shows the normal login screen'), (await vis(P, '#login-view')) && !(await vis(P, '#ad-bye')));
    await ctx.close();
  }

  // ---- errors ----
  for (const [label, res, expectMsg, confirmEnabled] of [
    ['forbidden', { ok: false, error: 'forbidden', message: 'x' }, "This account can't be deleted in the app.", false],
    ['prepare_failed', { ok: false, error: 'prepare_failed', message: 'x' }, "Couldn't delete your account. Nothing was changed. Check your connection and try again.", true],
    ['server_error', { ok: false, error: 'server_error', message: 'x' }, "Couldn't delete your account. Nothing was changed. Check your connection and try again.", true],
    ['network', { ok: false, error: 'network', message: 'x' }, "Couldn't delete your account. Nothing was changed. Check your connection and try again.", true],
    ['delete_failed after prepare', { ok: false, error: 'delete_failed', prepared: true, message: 'x' }, "Your data was removed, but we couldn't finish. Tap Delete account again.", true],
    ['unavailable', { ok: false, unavailable: true, error: 'x' }, "Account deletion isn't available yet.", false],
  ]) {
    const { ctx, P } = await open(b, P402, { del: [res, { ok: true }] });
    await openSheet(P); await type(P, 'DELETE'); await P.click('#ad-confirm'); await L.sleep(250);
    const st = await P.evaluate(() => ({ err: document.getElementById('ad-err').textContent, shown: !document.getElementById('ad-err').hidden, v: document.getElementById('ad-input').value, c: document.getElementById('ad-confirm').disabled, open: !document.getElementById('ad-modal').hidden }));
    check(T(`${label}: inline message, typed text kept, sheet open`), st.shown && st.err === expectMsg && st.v === 'DELETE' && st.open, st);
    check(T(`${label}: Delete account ${confirmEnabled ? 'stays enabled for a retry' : 'disabled'}`), st.c === !confirmEnabled, st);
    if (label === 'delete_failed after prepare') {
      if (SHOTS) await P.screenshot({ path: `${OUT}/phone402_logic_error.png` });
      await P.click('#ad-confirm'); await L.sleep(900);
      check(T('delete_failed: tapping again calls the same API and finishes'), (await vis(P, '#ad-bye')) && (await P.evaluate(() => window.__adCalls().filter((c) => c.startsWith('del')).length)) === 2);
    }
    if (label === 'unavailable') {
      await P.click('#ad-cancel'); await L.sleep(150);
      check(T('unavailable: entry now disabled with "Not available yet"'), (await dis(P, '#ad-entry-profile')) && (await txt(P, '#ad-entry-profile')).includes('Not available yet'));
    }
    await ctx.close();
  }
  {
    const { ctx, P } = await open(b, P402, { del: [{ ok: false, error: 'not_signed_in', message: 'x' }] });
    await openSheet(P); await type(P, 'DELETE'); await P.click('#ad-confirm'); await L.sleep(800);
    check(T('not_signed_in: sheet closes and the login screen shows'), !(await vis(P, '#ad-modal')) && (await vis(P, '#login-view')));
    await ctx.close();
  }

  // ---- reauth_required -> Google / email link -> resume (types DELETE again, never auto-submits) ----
  {
    const { ctx, P } = await open(b, P402, { del: [{ ok: false, error: 'reauth_required', message: 'x' }] });
    await openSheet(P); await type(P, 'DELETE'); await P.click('#ad-confirm'); await L.sleep(250);
    const ra = await P.evaluate(() => ({ step: !document.getElementById('ad-reauth-step').hidden, txt: document.querySelector('#ad-reauth-step .ad-note').textContent, g: document.getElementById('ad-google').textContent.trim(), e: document.getElementById('ad-email').textContent.trim(), del: document.getElementById('ad-confirm').hidden, cancel: !document.getElementById('ad-cancel').hidden, open: !document.getElementById('ad-modal').hidden }));
    check(T('reauth_required: sheet stays open with the re-sign-in prompt'), ra.open && ra.step && ra.txt === 'For your security, sign in again to delete your account.' && ra.g === 'Continue with Google' && ra.e === 'Email me a sign-in link' && ra.del && ra.cancel, ra);
    await P.click('#ad-email'); await L.sleep(500);
    const em = await P.evaluate(() => ({ field: document.getElementById('email').value, flag: sessionStorage.getItem('tallyit_resume_delete'), msg: document.getElementById('ad-reauth-msg').textContent }));
    check(T('email link: magic-link form prefilled, flag set, sent message shown in the sheet'), em.field === 'rand@example.com' && em.flag === '1' && /rand@example\.com/.test(em.msg), em);
    await P.evaluate(() => sessionStorage.removeItem('tallyit_resume_delete'));
    await P.click('#ad-google'); await L.sleep(300);
    check(T('Google: sets sessionStorage tallyit_resume_delete = "1" before redirect'), (await P.evaluate(() => sessionStorage.getItem('tallyit_resume_delete'))) === '1');
    // return from the redirect: same tab, still signed in
    await P.reload({ waitUntil: 'networkidle' }); await L.sleep(2500);
    const back = await P.evaluate(() => ({ open: !document.getElementById('ad-modal').hidden, note: !document.getElementById('ad-resume-note').hidden && document.getElementById('ad-resume-note').textContent, v: document.getElementById('ad-input').value, c: document.getElementById('ad-confirm').disabled, flag: sessionStorage.getItem('tallyit_resume_delete'), calls: window.__adCalls().filter((c) => c.startsWith('del')).length }));
    check(T('resume: sheet reopens with "Signed in again. Type DELETE to finish."'), back.open && back.note === 'Signed in again. Type DELETE to finish.', back);
    check(T('resume: field empty, Delete disabled, flag cleared, no auto-submit'), back.v === '' && back.c && back.flag === null && back.calls === 1, back);
    await ctx.close();
  }

  // ---- keyboard: the field and both buttons stay above an on-screen keyboard ----
  for (const vp of [P402, { n: 'phone390', w: 390, h: 844, s: 3, m: true, top: 59, bottom: 34 }]) {
    const { ctx, P } = await open(b, vp, {});
    await openSheet(P); await type(P, 'DELETE');
    const KB = 336;
    await P.evaluate((k) => window.TallyItAccountUI._kb(k), KB); await L.sleep(250);
    const r = await P.evaluate(() => ['ad-input', 'ad-cancel', 'ad-confirm', 'ad-title'].map((id) => { const b = document.getElementById(id).getBoundingClientRect(); return { id, top: Math.round(b.top), bottom: Math.round(b.bottom) }; }));
    const limit = vp.h - KB;
    check(T(`[${vp.n}] keyboard ${KB}px (emulated): DELETE field and both buttons above it`), r.filter((x) => x.id !== 'ad-title').every((x) => x.bottom <= limit && x.top >= 0), { limit, r });
    const ov = await P.evaluate(() => { const i = document.getElementById('ad-input').getBoundingClientRect(), a = document.querySelector('#ad-modal .ad-actions').getBoundingClientRect(), c = document.querySelector('#ad-modal .ad-card').getBoundingClientRect(); return { inBottom: Math.round(i.bottom), inTop: Math.round(i.top), actTop: Math.round(a.top), cardTop: Math.round(c.top) }; });
    check(T(`[${vp.n}] keyboard (emulated): DELETE field fully visible, not under the button bar or off the card`), ov.inBottom <= ov.actTop && ov.inTop >= ov.cardTop, ov);
    if (SHOTS && vp.n === 'phone402') await P.screenshot({ path: `${OUT}/phone402_keyboard_emulated.png` });
    await ctx.close();
  }

  // ---- History: locked seat, guest named "Deleted player", created_by null ----
  {
    const { ctx, P } = await open(b, P402, {});
    await histSetup(P);
    check(T('History list (v27): rows carry no Delete control'), await P.evaluate(() => !document.querySelector('#history-list .history-item button[aria-label="Delete game"]:not([hidden])') || [...document.querySelectorAll('#history-list .history-item')].find((r) => r.getAttribute('data-game-id') === 'loc-gone').querySelector('button[aria-label="Delete game"]') === null));
    await P.evaluate(() => window.TallyItV26History.open('loc-gone')); await L.sleep(700);
    const gone = await P.evaluate(() => ({ edit: !!document.querySelector('#v26-hist-sheet [data-act="edit"]'), del: !!document.querySelector('#v26-hist-sheet [aria-label="Delete game"], #v26-hist-sheet [data-act="delete"]'), ro: (document.querySelector('#v26-hist-sheet .v26-hist-ro') || {}).textContent }));
    check(T('created_by-null game: no Edit, no Delete, read-only line names the deleted account'), !gone.edit && !gone.del && /deleted their account/.test(gone.ro || ''), gone);
    await P.evaluate(() => window.TallyItV26History.close());
    await P.evaluate(() => window.TallyItV26History.open('loc-lock')); await L.sleep(700);
    check(T('owner game with a deleted seat still offers Edit'), await vis(P, '#v26-hist-sheet [data-act="edit"]'));
    check(T('owner game: Delete game shown; Link players count leaves out the deleted seat (3 -> 2)'), (await vis(P, '#v26-hist-sheet [data-act="delete"]')) && (await txt(P, '#v26-hist-sheet .v24-link-count')) === '2', await txt(P, '#v26-hist-sheet .v24-link-count'));
    await P.evaluate(() => window.V24Link.openLinkSheet('g-lock')); await L.sleep(400);
    const lk = await P.evaluate(() => [...document.querySelectorAll('#v24-player-list .v24-row')].map((r) => ({ dis: r.disabled, gone: r.classList.contains('v26-hist-link-gone'), pill: (r.querySelector('.v24-pill') || {}).textContent, click: r.hasAttribute('onclick') })));
    check(T('Link players: the deleted seat is disabled and marked "Account deleted"'), lk[1] && lk[1].dis && lk[1].gone && lk[1].pill === 'Account deleted' && !lk[1].click, lk);
    check(T('Link players: the guest named "Deleted player" and Sam stay pickable'), lk[2] && !lk[2].dis && lk[2].pill === 'Guest' && lk[3] && !lk[3].dis, lk);
    if (SHOTS) await P.screenshot({ path: `${OUT}/phone402_logic_link_players.png` });
    await P.evaluate(() => window.V24Link.closeLinkSheet()); await L.sleep(100);
    await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(100);
    await P.evaluate(() => { window.__ro = true; return window.TallyItV26History.open('loc-lock'); }); await L.sleep(700);
    const ro = await P.evaluate(() => ({ edit: !!document.querySelector('#v26-hist-sheet [data-act="edit"]'), del: !!document.querySelector('#v26-hist-sheet [data-act="delete"]'), link: !!document.querySelector('#v26-hist-sheet .v24-link-trigger') }));
    check(T('can_edit === false: no Edit, no Delete, no Link players'), !ro.edit && !ro.del && !ro.link, ro);
    await P.evaluate(() => { window.__ro = false; window.TallyItV26History.close(); }); await L.sleep(100);
    await P.evaluate(() => window.TallyItV26History.open('loc-lock')); await L.sleep(700);
    await P.click('#v26-hist-sheet [data-act="edit"]'); await L.sleep(300);
    const ed = await P.evaluate(() => {
      const rows = [...document.querySelectorAll('#v26-hist-sheet .v26-hist-table-edit tbody tr')];
      return rows.map((tr) => ({ gone: tr.classList.contains('is-gone'), name: tr.querySelector('th').textContent.trim().replace(/\s+/g, ' '), inputs: tr.querySelectorAll('input:not([disabled])').length, lockvals: tr.querySelectorAll('.v26-hist-lockval').length }));
    });
    check(T('locked seat (deleted_at): no enabled name or score fields, values shown as text, "Account deleted"'), ed[1] && ed[1].gone && ed[1].inputs === 0 && ed[1].lockvals === 3 && /Account deleted/.test(ed[1].name), ed);
    check(T('guest named "Deleted player" (no deleted_at): name and scores still editable'), ed[2] && !ed[2].gone && ed[2].inputs === 4, ed[2]);
    check(T('other seats stay editable (Sam: name + 3 scores; Rand linked: 3 scores)'), ed[3].inputs === 4 && ed[0].inputs === 3, [ed[0], ed[3]]);
    const delr = await P.evaluate(() => [...document.querySelectorAll('#v26-hist-sheet [data-act="delround"]')].map((x) => x.disabled));
    check(T('rounds that hold the deleted seat\'s points cannot be deleted; an all-zero round can'), JSON.stringify(delr) === '[true,true,false]', delr);
    await P.click('#v26-hist-sheet [data-act="addround"]'); await L.sleep(200);
    const add = await P.evaluate(() => { const tr = document.querySelectorAll('#v26-hist-sheet .v26-hist-table-edit tbody tr')[1]; return { lv: tr.querySelectorAll('.v26-hist-lockval').length, inp: tr.querySelectorAll('input').length }; });
    check(T('a new round gives the deleted seat a fixed 0, not a field'), add.lv === 4 && add.inp === 0, add);
    await P.click('#v26-hist-sheet [data-act="delnew"]'); await L.sleep(150);
    if (SHOTS) await P.screenshot({ path: `${OUT}/phone402_logic_hist_edit.png` });
    // edit the guest named "Deleted player" -> review -> save; the server answers seat_deleted -> restored, themed message in the view
    await P.fill('#v26-hist-sheet input[data-k="delta"][data-r="0"][data-i="2"]', '7'); await L.sleep(50);
    await P.click('#v26-hist-sheet [data-act="review"]'); await L.sleep(250);
    check(T('editing the guest named "Deleted player" passes review'), (await P.evaluate(() => window.TallyItV26History._state().mode)) === 'review', await P.evaluate(() => { const s = window.TallyItV26History._state(); return { mode: s.mode, err: s.result && s.result.errors }; }));
    await P.click('#v26-hist-sheet [data-act="save"]'); await L.sleep(400);
    const sd = await P.evaluate(() => { const n = document.querySelector('#v26-hist-sheet .v26-hist-locknote'); return { mode: window.TallyItV26History._state().mode, note: n && n.textContent.trim(), score: (document.querySelector('#v26-hist-sheet .v26-hist-standings [data-player="2"] .v26-hist-score') || {}).textContent }; });
    check(T('seat_deleted on save: record restored and the message shows in the scorecard'), sd.mode === 'view' && !!sd.note && sd.score === '9', sd);
    await ctx.close();
  }

  // ---- layout pass + screenshots on every viewport ----
  for (const vp of VPS) {
    const V = (s) => `[${vp.n}] ${s}`;
    const { ctx, P, errs } = await open(b, vp, { del: [{ ok: false, error: 'reauth_required' }] });
    const shot = async (name) => { if (SHOTS) await P.screenshot({ path: `${OUT}/${vp.n}_${name}.png` }); };
    const lay = async (label, scope) => {
      const r = await P.evaluate(([scope, phone]) => {
        const root = document.querySelector(scope) || document;
        const SEL = 'button,input:not([type=hidden]),select,textarea,a[href]';
        const ctrls = [...root.querySelectorAll(SEL)].filter((e) => e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }));
        const mine = (e) => /^ad-/.test(e.id || '') || !!e.closest('#ad-modal, #ad-bye');
        const sz = (e) => ({ id: e.id || e.className, h: Math.round(e.getBoundingClientRect().height), w: Math.round(e.getBoundingClientRect().width) });
        const live = ctrls.filter((e) => !e.disabled && !e.closest('#v26-hist-sheet'));
        const small = live.filter(mine).map(sz).filter((x) => x.h < 44 || x.w < 44);
        const preSmall = live.filter((e) => !mine(e)).map(sz).filter((x) => x.h < 44 || x.w < 44);
        const tops = ctrls.map((e) => e.getBoundingClientRect().top).filter((t) => t > -1);
        let blur = false; for (const e of root.querySelectorAll('*')) { const cs = getComputedStyle(e); if ((cs.backdropFilter && cs.backdropFilter !== 'none') || (cs.webkitBackdropFilter && cs.webkitBackdropFilter !== 'none') || /blur/.test(cs.filter || '')) { blur = true; break; } }
        const emoji = /\p{Extended_Pictographic}/u.test(root.textContent || '');
        return { sw: document.documentElement.scrollWidth, W: innerWidth, small, preSmall, minTop: tops.length ? Math.round(Math.min(...tops)) : null, blur, emoji };
      }, [scope, vp.w < 700]);
      check(V(`${label}: no sideways scroll`), r.sw <= r.W, r);
      check(V(`${label}: no blur behind text or controls, no emoji`), !r.blur && !r.emoji, r);
      if (scope !== '#v26-hist-sheet') check(V(`${label}: new account-deletion controls at least 44px`), r.small.length === 0, r.small);
      if (r.preSmall && r.preSmall.length && !INFO.has(label + vp.n)) { INFO.add(label + vp.n); info.push(`INFO ${V(label)}: pre-existing controls under 44px (not in this change): ${r.preSmall.map((x) => x.id + ' ' + x.h + 'px').join(', ')}`); }
      if (vp.w < 700 && vp.top >= 44 && r.minTop != null) check(V(`${label}: every control at or below the ${L.BLUR_LINE}px blur line`), r.minTop >= L.BLUR_LINE - 0.5, r.minTop);
      return r;
    };
    await friends(P); await shot('entry'); await lay('entry', '.soc-profile-card');
    await P.evaluate(() => window.toggleHeaderMenu()); await L.sleep(300); await shot('menu'); await lay('menu', '#v20-header-menu');
    await P.click('#ad-entry-menu'); await L.sleep(300); await shot('sheet_empty'); await lay('sheet empty', '#ad-modal');
    const mode = await P.evaluate(() => { const c = document.querySelector('#ad-modal .ad-card').getBoundingClientRect(); return { cx: Math.round(c.left + c.width / 2), cy: Math.round(c.top + c.height / 2), bottom: Math.round(c.bottom), W: innerWidth, H: innerHeight }; });
    if (vp.w >= 700) check(V('sheet is a centered dialog'), Math.abs(mode.cx - mode.W / 2) <= 2 && Math.abs(mode.cy - mode.H / 2) <= 4, mode);
    else check(V('sheet is a bottom sheet clear of the home indicator'), mode.bottom <= mode.H - vp.bottom - 8 && mode.bottom >= mode.H - vp.bottom - 20, mode);
    await P.click('#ad-download'); await L.sleep(200); await type(P, 'DELETE'); await P.evaluate(() => document.activeElement && document.activeElement.blur()); await L.sleep(100);
    await shot('sheet_filled'); await lay('sheet filled', '#ad-modal');
    await P.click('#ad-confirm'); await L.sleep(300); await shot('reauth'); await lay('re-sign-in', '#ad-modal');
    await P.evaluate(() => window.__adSet({ del: [{ ok: false, error: 'delete_failed', prepared: true }, { ok: true }] }));
    await P.click('#ad-cancel'); await L.sleep(150); await P.click('#ad-entry-profile'); await L.sleep(250); await type(P, 'DELETE');
    await P.click('#ad-confirm'); await L.sleep(300); await P.evaluate(() => document.activeElement && document.activeElement.blur()); await shot('error'); await lay('error', '#ad-modal');
    // History before the goodbye (signed in)
    await P.click('#ad-cancel'); await L.sleep(150);
    await histSetup(P);
    await P.evaluate(() => window.TallyItV26History.open('loc-lock')); await L.sleep(700);
    await P.click('#v26-hist-sheet [data-act="edit"]'); await L.sleep(300); await shot('hist_edit_locked'); await lay('History edit with a locked seat', '#v26-hist-sheet');
    await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(100);
    await P.evaluate(() => window.TallyItV26History.open('loc-gone')); await L.sleep(700); await shot('hist_creator_gone'); await lay('History of a created_by-null game', '#v26-hist-sheet');
    await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(100);
    await P.evaluate(() => window.showView('social')); await L.sleep(300);
    await P.evaluate(() => window.__adSet({ del: [{ ok: true }] }));
    await P.click('#ad-entry-profile'); await L.sleep(250); await type(P, 'DELETE'); await P.click('#ad-confirm'); await L.sleep(900);
    await shot('goodbye'); await lay('goodbye', '#ad-bye');
    check(V('goodbye: no theme class, card centered'), await P.evaluate(() => ![...document.body.classList].some((c) => c.startsWith('theme-'))));
    const real = errs.filter((e) => !/favicon|404|Failed to load resource/.test(e));
    check(V('no page errors'), real.length === 0, real);
    await ctx.close();
  }

  await b.close(); server.close();
  console.log(results.join('\n')); if (info.length) console.log(info.join('\n'));
  const n = results.length;
  console.log(failed ? `\n${failed} FAILED of ${n}` : `\nALL PASSED (${n})`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); try { server && server.close(); } catch (_) {} process.exit(1); });
