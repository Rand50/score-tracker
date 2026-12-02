// v28 sweep fixes (UI): dock Undo slot, sheets hide dock + nav, Log sheet A, themed dialogs, Escape / Back order, Link players Done,
// Create Group Escape, Friends B, Setup single-option picker, Custom header, shared nav structure, 44px audit on every game and screen.
// Scoring's TallyDockUndo / TallyLogSheet are STUBBED here (their real modules ship from scoring/v28-undo-log).
// Usage: cd pwtest && node v28_sweep.js   (ROOT, PORT, ONLY=phone402,desk optional). Ends with ALL PASSED or N FAILED.
const path = require('path');
const L = require('./lib262.js');
const chromePath = require('./chrome_path');
const PORT = +(process.env.PORT || 54420);
const GAMES = ['flip7', '7wonders', 'carcassonne', 'catan', 'ohhell', 'hearts', 'nertz', 'rummikub', 'qwirkle', 'spoons', 'other'];
const VPS = [
  { n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34 },
  { n: 'phone402i0', w: 402, h: 874, s: 3, m: true, top: 0, bottom: 0 },
  { n: 'ipadP', w: 820, h: 1180, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'ipadL', w: 1180, h: 820, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'desk', w: 1440, h: 900, s: 1, m: false, top: 0, bottom: 0 },
];
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const results = []; let failed = 0;
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 600) : ''}`); if (!c) failed++; };
const STUB = `window.__undoCalls = []; window.__undoCan = {}; window.__logCalls = [];
  window.TallyDockUndo = { canUndo: function (k) { return window.__undoCan[k] === true; }, undo: function (k) { window.__undoCalls.push(k); if (window.__undoCan[k]) { window.__undoCan[k] = false; document.dispatchEvent(new CustomEvent('tally:undo-change', { detail: { game: k, canUndo: false } })); return true; } return false; } };
  window.TallyLogSheet = { logGame: function () { window.__logCalls.push('log'); var m = document.getElementById('v21-end-game-modal'); if (m) m.hidden = true; document.documentElement.classList.remove('v21-sheet-open'); return window.endGame && window.endGame(); }, keepPlaying: function () { window.__logCalls.push('keep'); var m = document.getElementById('v21-end-game-modal'); if (m) m.hidden = true; document.documentElement.classList.remove('v21-sheet-open'); return true; } };
  // When Scoring's real modules are in the tree they would replace the stubs at load; keep the stubs (the real ones are kept aside).
  ['TallyDockUndo', 'TallyLogSheet'].forEach(function (k) { var stub = window[k]; Object.defineProperty(window, k, { configurable: true, get: function () { return stub; }, set: function (v) { window['__real' + k] = v; } }); });`;
// 44px audit (browser side): every visible, enabled control; an input inside a >=44px label row counts as that row
function audit44(scope) {
  const SEL = 'button,select,input:not([type=hidden]),textarea,a[href],[role=button],[role=tab],[role=option],summary,.chip-remove';
  const root = scope ? document.querySelector(scope) : document; const bad = [];
  if (!root) return ['scope missing: ' + scope];
  for (const e of root.querySelectorAll(SEL)) {
    if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || e.closest('[inert]') || e.closest('svg')) continue;
    if (getComputedStyle(e).pointerEvents === 'none') continue;
    const r = e.getBoundingClientRect(); if (r.width < 2 || r.height < 2) continue;
    if (r.bottom < 0 || r.top > innerHeight * 3) continue;
    if (r.width >= 43.5 && r.height >= 43.5) continue;
    const lab = e.closest('label') || (e.id && document.querySelector(`label[for="${e.id}"]`));
    if ((e.type === 'checkbox' || e.type === 'radio') && lab) { const q = lab.getBoundingClientRect(); if (q.height >= 43.5 && q.width >= 43.5) continue; }
    if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && e.closest('p')) continue; // inline text links in a sentence
    bad.push(`${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${String(e.className).split(' ')[0]} "${(e.textContent || e.getAttribute('aria-label') || '').trim().slice(0, 18)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  return bad;
}
let server;
(async () => {
  server = L.serve(process.env.ROOT || path.join(__dirname, '..'), PORT);
  const b = await L.chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox', '--hide-scrollbars'] });
  // ---------- 1. the tree's own hook state: Scoring's real TallyDockUndo (integration) or none (UI branch alone) ----------
  {
    const vp = VPS[0]; const { ctx, P, errs } = await L.open(b, vp, PORT);
    const OLD = ['gen-undo', 'f7-undo', 'cc-undo', 'btn-undo', 'nz-undo', 'rk-undo', 'sw-btn-undo', 'ht-btn-undo', 'oh-btn-undo', 'qw-btn-undo', 'sp-btn-undo', 'sp-btn-undo-top'];
    const real = await P.evaluate(() => !!(window.TallyDockUndo && typeof window.TallyDockUndo.register === 'function'));
    const old = await P.evaluate((ids) => ids.filter((id) => document.getElementById(id)), OLD);
    check('v28: none of the 12 old per-game Undo buttons is in the DOM (the dock is the only Undo)', old.length === 0, old);
    await P.evaluate(() => { window.showView('new'); window.quickStart('hearts'); window.startGame(); }); await L.sleep(700);
    const s = await P.evaluate(() => ({ labels: [...document.querySelectorAll('#v262-ctl .v262-btn')].map((x) => x.textContent.trim()), dis: document.getElementById('v262-undo').disabled }));
    check(`v28 ${real ? 'real hook' : 'no hook'}: dock is Undo | Leave | Log | Delete and Undo starts disabled`, JSON.stringify(s.labels) === '["Undo","Leave","Log","Delete"]' && s.dis, s);
    if (real) {
      // Catan: one VP step is one undoable action; the dock enables, one tap reverts it, the slot disables again
      await P.evaluate(() => { window.discardGame && window.discardGame(); window.showView('new'); window.quickStart('catan'); for (const n of ['Audrey', 'Kit']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(700);
      await P.evaluate(() => { window.selectCatanPlayer && window.selectCatanPlayer(0); window.catanStep(1); }); await L.sleep(250);
      const c1 = await P.evaluate(() => ({ dis: document.getElementById('v262-undo').disabled, s: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }));
      await P.click('#v262-undo'); await L.sleep(300);
      const c2 = await P.evaluate(() => ({ dis: document.getElementById('v262-undo').disabled, s: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }));
      check('v28 real hook (catan): +1 VP enables the dock Undo; one tap reverts it and disables the slot', !c1.dis && c1.s.some((x) => x > 0) && c2.dis && c2.s.every((x) => x === 0), { c1, c2 });
      // Custom ('other'): a round enables Undo; one tap reverts it
      await P.evaluate(() => { window.discardGame && window.discardGame(); window.showView('new'); window.quickStart('other'); for (const n of ['Audrey', 'Kit']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(700);
      await P.locator('.player-row').first().click(); await L.sleep(250); await P.fill('#simple-pts', '5'); await P.click('#commit-simple'); await L.sleep(350);
      const o1 = await P.evaluate(() => ({ dis: document.getElementById('v262-undo').disabled, s: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }));
      await P.click('#v262-undo'); await L.sleep(300);
      const o2 = await P.evaluate(() => ({ dis: document.getElementById('v262-undo').disabled, s: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }));
      check('v28 real hook (other): a round enables the dock Undo; one tap reverts it', !o1.dis && o1.s.includes(5) && o2.dis && o2.s.every((x) => x === 0), { o1, o2 });
      await P.evaluate(() => { window.discardGame && window.discardGame(); window.showView('new'); window.quickStart('hearts'); window.startGame(); }); await L.sleep(700);
    }
    await P.click('#v262-log'); await L.sleep(250);
    const lg = await P.evaluate(() => ({ t: document.getElementById('v21-end-game-title').textContent, btns: [...document.querySelectorAll('#v21-end-game-modal .v21-sheet-actions button')].filter((x) => x.checkVisibility()).map((x) => x.textContent.replace(/\s+/g, ' ').trim()) }));
    await P.click('#btn-v21-end-cancel'); await L.sleep(200);
    const closed = await P.evaluate(() => document.getElementById('v21-end-game-modal').hidden && !!window.ScoreTracker.getState().currentGame);
    check(`v28 ${real ? 'real hook' : 'no hook'}: Log sheet Keep playing closes it, game untouched`, closed, lg);
    check(`v28 zero console errors (${real ? 'real Scoring hooks' : 'no Scoring hooks'})`, errs.length === 0, errs);
    await ctx.close();
  }
  for (const vp of VPS) {
    if (only && !only.includes(vp.n)) continue;
    const T = (s) => `[${vp.n}] ${s}`;
    const ctx = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m });
    await ctx.addInitScript(STUB);
    await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: L.fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') }));
    const P = await ctx.newPage(); const errs = []; const dialogs = [];
    P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    P.on('dialog', (d) => { dialogs.push(d.type() + ':' + d.message()); d.dismiss(); });
    const cdp = await ctx.newCDPSession(P); const inset = () => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top, bottom: vp.bottom, left: 0, right: 0 } });
    await inset(); await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' }); await inset();
    await P.evaluate(() => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: 'user-dev-1', email: 'rand@example.com' } })); await L.sleep(1200);
    const sw = async () => P.evaluate(() => document.documentElement.scrollWidth === innerWidth && document.body.scrollWidth <= innerWidth);
    const start = async (g, names = ['Audrey', 'Kit']) => { await P.evaluate(([g, names]) => { try { window.ScoreTracker.discardActive && window.ScoreTracker.discardActive(); } catch (_) {} window.showView('new'); window.quickStart(g); for (const nm of names) { const i = document.getElementById('new-player-name'); if (i) { i.value = nm; window.addPlayer(); } } }, [g, names]); await L.sleep(300); };
    const play = async () => { await P.evaluate(() => window.startGame()); await L.sleep(700); };
    const navInfo = () => P.evaluate(() => { const n = document.querySelector('.bottom-nav'), r = n.getBoundingClientRect(); return { h: Math.round(r.height), bottom: Math.round(r.bottom), btn: [...n.querySelectorAll('button')].map((x) => { const q = x.getBoundingClientRect(); return [Math.round(q.width), Math.round(q.height)]; }), labels: [...n.querySelectorAll('button')].map((x) => x.textContent.trim()), tt: getComputedStyle(n.querySelector('button')).textTransform, bg: getComputedStyle(n).backgroundColor, bf: getComputedStyle(n).backdropFilter }; });

    // ---------- 2. every game: dock, nav, 44px, Undo through the hook ----------
    const navH = new Set(); const gameAudit = {};
    for (const g of GAMES) {
      await start(g);
      const setupBad = await P.evaluate(audit44, '#view-new');
      gameAudit['setup_' + g] = setupBad;
      if (g === 'spoons' || g === 'other') {
        const single = await P.evaluate(() => { const s = document.getElementById('version-select'); return { n: s.options.length, vis: s.checkVisibility(), lab: document.querySelector('label[for="version-select"]').checkVisibility() }; });
        check(T(`QA-021 ${g}: the one-option version picker is hidden`), single.n <= 1 && !single.vis && !single.lab, single);
      }
      await play();
      const d = await P.evaluate((g) => { const c = document.getElementById('v262-ctl'); const bs = [...c.querySelectorAll('.v262-btn')]; return { on: c.checkVisibility(), labels: bs.map((x) => x.textContent.trim()), sizes: bs.map((x) => { const r = x.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; }), undoDis: document.getElementById('v262-undo').disabled, hidden: ['#ht-btn-undo', '#oh-btn-undo', '#qw-btn-undo', '#f7-undo', '#cc-undo', '#sp-btn-undo-top', '#sp-btn-undo', '#btn-undo', '#sw-btn-undo', '#rk-undo', '#nz-undo', '#gen-undo'].filter((s) => { const e = document.querySelector(s); return e && e.checkVisibility(); }), key: window.ScoreTracker.getState().currentGame.type }; }, g);
      check(T(`UI-007 B ${g}: dock is Undo | Leave | Log | Delete, every slot >= 44px tall, no in-screen Undo left`), d.on && JSON.stringify(d.labels) === '["Undo","Leave","Log","Delete"]' && d.sizes.every(([w, h]) => w >= 44 && h >= 44) && d.hidden.length === 0, d);
      // Undo slot: disabled until Scoring says canUndo; enabled by the change event; tap calls undo(gameKey) with the tracker type key
      await P.evaluate((k) => { window.__undoCan[k] = true; document.dispatchEvent(new CustomEvent('tally:undo-change', { detail: { game: k, canUndo: true } })); }, d.key); await L.sleep(60);
      const en = await P.evaluate(() => !document.getElementById('v262-undo').disabled);
      await P.click('#v262-undo'); await L.sleep(80);
      const after = await P.evaluate(() => ({ calls: window.__undoCalls.slice(-1), dis: document.getElementById('v262-undo').disabled }));
      check(T(`UI-007 B ${g}: Undo slot follows tally:undo-change and calls TallyDockUndo.undo("${d.key}")`), d.undoDis && en && after.calls[0] === d.key && after.dis, { first: d.undoDis, en, after });
      const nv = await navInfo(); navH.add(nv.h + '|' + nv.btn.map((x) => x[1]).join(','));
      check(T(`UI-008 B ${g}: nav is Play / Tracker / Friends / History, sentence case, solid, every tab >= 44px`), JSON.stringify(nv.labels) === '["Play","Tracker","Friends","History"]' && nv.tt === 'none' && nv.btn.every(([w, h]) => w >= 44 && h >= 44) && /rgb\(/.test(nv.bg) && (nv.bf === 'none' || !nv.bf), nv);
      gameAudit['score_' + g] = await P.evaluate(audit44, '#view-active');
      check(T(`no sideways scroll on ${g} setup + score`), await sw());
      if (g === 'other') {
        const cu = await P.evaluate(() => ({ hdr: document.querySelector('.app-header').checkVisibility(), theme: document.body.classList.contains('theme-custom'), title: document.getElementById('gen-title').textContent }));
        check(T('QA-011 / UI-013 Custom: no app header on the score screen, body.theme-custom, title "Custom game"'), !cu.hdr && cu.theme && cu.title === 'Custom game', cu);
      }
    }
    check(T('UI-008 B: the nav has the same height and tab size on all 11 games'), navH.size === 1, [...navH]);
    for (const [k, v] of Object.entries(gameAudit)) check(T(`44px audit: ${k}`), v.length === 0, v.slice(0, 8));

    // ---------- 3. Log sheet A through TallyLogSheet ----------
    await start('flip7'); await play();
    await P.click('#v262-log'); await L.sleep(250);
    const ls = await P.evaluate(() => ({ t: document.getElementById('v21-end-game-title').textContent, btns: [...document.querySelectorAll('#v21-end-game-modal button')].filter((x) => x.checkVisibility()).map((x) => (x.querySelector('.v21-sheet-btn-title') || x).textContent.trim() || x.getAttribute('aria-label')), navHidden: getComputedStyle(document.querySelector('.bottom-nav')).visibility === 'hidden', dockHidden: getComputedStyle(document.getElementById('v262-ctl')).visibility === 'hidden', audit: null }));
    ls.audit = await P.evaluate(audit44, '#v21-end-game-modal');
    check(T('UI-009 A: Log sheet reads "Log Flip 7 to History?" with Log game and Keep playing only (plus Close), every target >= 44'), ls.t === 'Log Flip 7 to History?' && JSON.stringify(ls.btns) === '["Close","Log game","Keep playing"]' && ls.audit.length === 0, ls);
    check(T('UI-001 A: the Log sheet hides the dock and the bottom nav'), ls.navHidden && ls.dockHidden, ls);
    await P.click('#btn-v21-end-cancel'); await L.sleep(200);
    const kp = await P.evaluate(() => ({ calls: window.__logCalls.slice(), open: !document.getElementById('v21-end-game-modal').hidden, game: !!window.ScoreTracker.getState().currentGame, nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility }));
    check(T('UI-009 A: Keep playing calls TallyLogSheet.keepPlaying(), closes, game untouched, nav back'), kp.calls.join() === 'keep' && !kp.open && kp.game && kp.nav === 'visible', kp);
    await P.click('#v262-log'); await L.sleep(200); await P.click('#btn-v21-end-save'); await L.sleep(500);
    const lgd = await P.evaluate(() => ({ calls: window.__logCalls.slice(), game: !!window.ScoreTracker.getState().currentGame }));
    check(T('UI-009 A: Log game calls TallyLogSheet.logGame() (the existing save path)'), lgd.calls.join() === 'keep,log' && !lgd.game, lgd);

    // ---------- 4. Catan: board sheet hides dock + nav at every size; dice sheet; Reset via themed confirm ----------
    await start('catan'); await play();
    await P.click('#v27-cb-board-btn'); await L.sleep(600);
    const cs = await P.evaluate(() => { const c = document.getElementById('v27-cb-close').getBoundingClientRect(); return { nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility, dock: getComputedStyle(document.getElementById('v262-ctl')).visibility, inert: document.querySelector('.bottom-nav').hasAttribute('inert') && document.getElementById('v262-ctl').hasAttribute('inert'), closeTop: Math.round(c.top), closeW: Math.round(c.width) }; });
    check(T('UI-001 A / QA-002: Catan board sheet hides and inerts the dock and nav'), cs.nav === 'hidden' && cs.dock === 'hidden' && cs.inert, cs);
    if (vp.top >= 44) check(T('UI-002: Catan board Close sits at or below the 112px line'), cs.closeTop >= 111.5 && cs.closeW >= 44, cs);
    await P.keyboard.press('Escape'); await L.sleep(300);
    await P.evaluate(() => window.openDiceModal && window.openDiceModal()); await L.sleep(500);
    const dm = await P.evaluate(() => { const c = document.getElementById('dice-close-btn').getBoundingClientRect(); return { top: Math.round(c.top), w: Math.round(c.width), h: Math.round(c.height), nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility }; });
    check(T('UI-002 / QA-016: dice Close is 44x44' + (vp.top >= 44 ? ', at or below 112px' : '') + ', nav hidden behind the dice sheet'), dm.w >= 44 && dm.h >= 44 && (vp.top < 44 || dm.top >= 111.5) && dm.nav === 'hidden', dm);
    await P.keyboard.press('Escape'); await L.sleep(300);
    await P.evaluate(() => { window.selectCatanPlayer && window.selectCatanPlayer(0); window.catanStep(1); }); await L.sleep(150);
    await P.evaluate(() => { const b = document.getElementById('btn-reset-scores'); b.scrollIntoView({ block: 'center' }); });
    const nD = dialogs.length; await P.click('#btn-reset-scores'); await L.sleep(250);
    const rc = await P.evaluate(() => ({ open: !document.getElementById('tt-dlg').hidden, msg: document.getElementById('tt-dlg-msg').textContent, ok: document.getElementById('tt-dlg-ok').textContent, nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility }));
    check(T('QA-009: Catan Reset Scores asks in a themed in-app sheet (no native confirm)'), rc.open && /Reset every player/.test(rc.msg) && rc.ok === 'Reset' && dialogs.length === nD && rc.nav === 'hidden', rc);
    await P.click('#tt-dlg-cancel'); await L.sleep(150);
    await P.click('#btn-reset-scores'); await L.sleep(200); await P.click('#tt-dlg-ok'); await L.sleep(250);
    const rs = await P.evaluate(() => ({ open: !document.getElementById('tt-dlg').hidden, scores: window.ScoreTracker.getState().currentGame.players.map((p) => p.score || 0) }));
    check(T('QA-009: OK on the themed sheet runs the reset; nothing native was shown'), !rs.open && rs.scores.every((x) => x === 0) && dialogs.length === nD, rs);

    // ---------- 5. Start Scoring with no players -> themed alert; Rummikub Add player -> themed prompt ----------
    await P.evaluate(() => { try { window.ScoreTracker.discardActive && window.ScoreTracker.discardActive(); } catch (_) {} window.showView('new'); window.quickStart('hearts'); document.querySelectorAll('#player-chips input[type=checkbox]').forEach((c) => { if (c.checked) c.click(); }); }); await L.sleep(250);
    await P.evaluate(() => { document.querySelectorAll('#player-chips .chip-remove').forEach((x) => x.click()); }); await L.sleep(200);
    await P.click('#btn-v21-start-scoring'); await L.sleep(250);
    const al = await P.evaluate(() => ({ open: !document.getElementById('tt-dlg').hidden, msg: document.getElementById('tt-dlg-msg').textContent, cancel: document.getElementById('tt-dlg-cancel').hidden, game: !!window.ScoreTracker.getState().currentGame }));
    check(T('QA-009: Start Scoring with no players explains it in a themed sheet with one OK (no native alert)'), al.open && /at least one player/.test(al.msg) && al.cancel && !al.game && dialogs.length === nD, al);
    await P.keyboard.press('Escape'); await L.sleep(150);
    check(T('Escape closes the themed sheet'), await P.evaluate(() => document.getElementById('tt-dlg').hidden));
    await start('rummikub'); await play();
    const n0 = await P.evaluate(() => window.ScoreTracker.getState().currentGame.players.length);
    await P.evaluate(() => document.getElementById('rk-add-player').scrollIntoView({ block: 'center' })); await P.click('#rk-add-player'); await L.sleep(250);
    const pr = await P.evaluate(() => ({ open: !document.getElementById('tt-dlg').hidden, input: !document.getElementById('tt-dlg-input').hidden, msg: document.getElementById('tt-dlg-msg').textContent, ok: document.getElementById('tt-dlg-ok').textContent }));
    await P.fill('#tt-dlg-input', 'Zed'); await P.press('#tt-dlg-input', 'Enter'); await L.sleep(300);
    const pl = await P.evaluate(() => window.ScoreTracker.getState().currentGame.players.map((p) => p.name));
    check(T('QA-009: Rummikub Add player asks for the name in a themed sheet and adds it'), pr.open && pr.input && /New player name/.test(pr.msg) && pr.ok === 'Add player' && pl.length === n0 + 1 && pl.includes('Zed') && dialogs.length === nD, { pr, pl });

    // ---------- 6. Friends B + Create Group Escape ----------
    await P.evaluate(() => { try { window.ScoreTracker.discardActive && window.ScoreTracker.discardActive(); } catch (_) {} window.showView('social'); }); await L.sleep(900);
    const fr = await P.evaluate(() => ({ save: document.getElementById('btn-save-display-name').checkVisibility(), refresh: document.getElementById('btn-refresh-social').checkVisibility(), copy: (() => { const r = document.getElementById('btn-copy-code').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })(), copyLabel: document.getElementById('btn-copy-code').getAttribute('aria-label') }));
    await P.fill('#soc-display-name', 'Rand W'); await L.sleep(80);
    const fr2 = await P.evaluate(() => document.getElementById('btn-save-display-name').checkVisibility());
    check(T('UI-004 B: Save only after an edit, Copy is a 44px icon button, Refresh removed'), !fr.save && fr2 && !fr.refresh && fr.copy[0] >= 44 && fr.copy[1] >= 44 && fr.copy[0] <= 48 && /Copy friend code/.test(fr.copyLabel), { fr, fr2 });
    const fa = await P.evaluate(audit44, '#view-social');
    check(T('44px audit: Friends'), fa.length === 0, fa.slice(0, 8));
    await P.evaluate(() => { window.SocialUI.switchSocialTab('groups'); window.openCreateGroup ? window.openCreateGroup() : window.SocialUI.openCreateGroupModal(); }); await L.sleep(300);
    await P.click('#btn-group-add-guest'); await L.sleep(100);
    const cgm = await P.evaluate(() => document.getElementById('soc-group-modal-msg').textContent);
    const cga = await P.evaluate(audit44, '#soc-create-group-modal');
    await P.keyboard.press('Escape'); await L.sleep(200);
    const cgOpen = await P.evaluate(() => !document.getElementById('soc-create-group-modal').hidden);
    check(T('QA-010: Create Group "+" with no name explains why; Escape closes the sheet; targets >= 44'), /guest name/.test(cgm) && !cgOpen && cga.length === 0, { cgm, cgOpen, cga });

    // ---------- 7. History detail + Link players: Escape / Back close the sheet first, Done ----------
    const seeded = await P.evaluate(() => { window.TallyItV24Backend && (window.TallyItV24Backend.isMigrationReady = () => true); const sh = window.ScoreTracker.getState().social.shared; const t = new Date(Date.now() - 3600e3).toISOString();
      sh.push({ id: '2a2b2c2d-0000-4000-8000-000000000a01', client_game_id: 'c_catan_v28', type: 'catan', created_by: 'user-dev-1', created_by_name: 'Rand', endTime: t, startTime: t, winner: 'Rand', players: [{ name: 'Rand', score: 10, user_id: 'user-dev-1' }, { name: 'Audrey', score: 8 }, { name: 'Zach', score: 6 }] });
      window.showView('history'); return sh.length; }); await L.sleep(900);
    const opened = await P.evaluate(() => { const c = document.querySelector('#history-list .v27-hl-card[data-shared-id="2a2b2c2d-0000-4000-8000-000000000a01"]'); if (!c) return false; c.click(); return true; }); await L.sleep(1000);
    const hasLink = opened && await P.evaluate(() => { const t = document.querySelector('#v26-hist-sheet .v24-link-trigger'); return !!(t && t.checkVisibility()); });
    if (hasLink) {
      const openLink = async () => { await P.click('#v26-hist-sheet .v24-link-trigger'); await L.sleep(600); };
      await openLink();
      const lk = await P.evaluate(() => ({ open: !document.getElementById('v24-link-sheet').hidden, done: document.getElementById('v24-link-done').checkVisibility(), nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility }));
      const la = await P.evaluate(audit44, '#v24-link-sheet');
      await P.keyboard.press('Escape'); await L.sleep(300);
      const e1 = await P.evaluate(() => ({ link: !document.getElementById('v24-link-sheet').hidden, detail: !document.getElementById('v26-hist-sheet').hidden }));
      check(T('QA-023: Escape closes Link players first and leaves the History detail open; Done shown; targets >= 44'), lk.open && lk.done && lk.nav === 'hidden' && !e1.link && e1.detail && la.length === 0, { lk, e1, la });
      await openLink(); await P.click('#v24-link-done'); await L.sleep(300);
      const e2 = await P.evaluate(() => ({ link: !document.getElementById('v24-link-sheet').hidden, detail: !document.getElementById('v26-hist-sheet').hidden }));
      check(T('QA-023: Done closes Link players, detail stays'), !e2.link && e2.detail, e2);
      await openLink(); await P.goBack().catch(() => {}); await L.sleep(400);
      const e3 = await P.evaluate(() => ({ link: !document.getElementById('v24-link-sheet').hidden, detail: !document.getElementById('v26-hist-sheet').hidden, url: location.pathname }));
      check(T('QA-023: browser Back closes Link players and stays in the app'), !e3.link && e3.detail && /game_tracker/.test(e3.url), e3);
      await openLink(); await P.evaluate(() => { const c = document.querySelector('#v26-hist-sheet [data-act="close"]'); if (c) c.click(); }); await L.sleep(400);
      const e4 = await P.evaluate(() => ({ link: !document.getElementById('v24-link-sheet').hidden, detail: !document.getElementById('v26-hist-sheet').hidden }));
      check(T('QA-023: closing the detail never leaves Link players floating over History'), !e4.link && !e4.detail, e4);
      const hd = await P.evaluate(audit44, null);
      check(T('44px audit: History list'), hd.length === 0, hd.slice(0, 8));
    } else check(T('QA-023: seeded History record opens with Link players'), false, { opened });

    // ---------- 8. Header menu, Play, Tracker empty ----------
    await P.evaluate(() => window.showView('new')); await L.sleep(300);
    await P.click('#btn-header-menu'); await L.sleep(300);
    const hm = await P.evaluate(audit44, null);
    check(T('44px audit: Play + header menu (UI-003 / QA-003)'), hm.length === 0, hm.slice(0, 8));
    await P.keyboard.press('Escape'); await P.evaluate(() => window.closeHeaderMenu && window.closeHeaderMenu()); await L.sleep(200);
    if (vp.n === 'desk') { const cols = await P.evaluate(() => getComputedStyle(document.getElementById('v26-all-grid')).gridTemplateColumns.split(' ').length); check(T('UI-019 A: desktop Play grid has 6 columns'), cols === 6, cols); }
    check(T('no sideways scroll on Play / Friends / History'), await sw());
    check(T('zero console / page errors'), errs.length === 0, errs.slice(0, 6));
    check(T('no native dialogs were shown in the whole run'), dialogs.length === 0, dialogs);
    // ---------- 9. gate 2: sheets hide the nav ICONS too, 560 column on all 11 games, Carcassonne top y, Ready bar, Catan note, motion, glyphs ----------
    {
      // fresh page for gate 2 so the earlier sections' roster edits do not carry over
      const ctx9 = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m });
      await ctx9.addInitScript(STUB);
      await ctx9.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: L.fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') }));
      const P = await ctx9.newPage(); const errs = []; const dialogs = [];
      P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
      P.on('dialog', (d) => { dialogs.push(d.type() + ':' + d.message()); d.dismiss(); });
      const cdp9 = await ctx9.newCDPSession(P); const inset9 = () => cdp9.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top, bottom: vp.bottom, left: 0, right: 0 } });
      await inset9(); await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' }); await inset9();
      await P.evaluate(() => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: 'user-dev-1', email: 'rand@example.com' } })); await L.sleep(1200);
      const start9 = async (g) => { await P.evaluate((g) => { try { window.discardGame && window.discardGame(); } catch (_) {} try { window.ScoreTracker.discardActive && window.ScoreTracker.discardActive(); } catch (_) {} window.showView('new'); window.quickStart(g); const have = [...document.querySelectorAll('#player-chips .player-chip')].length; for (const nm of ['Audrey', 'Kit', 'Zoe'].slice(0, Math.max(0, 3 - have))) { const i = document.getElementById('new-player-name'); if (i) { i.value = nm; window.addPlayer(); } } window.scrollTo(0, 0); }, g); await L.sleep(350); };
      const play9 = async () => { try { await P.evaluate(() => window.startGame()); } catch (e) { console.log('DBG', e.message.slice(0, 60), JSON.stringify(await P.evaluate(() => ({ chips: [...document.querySelectorAll('#player-chips .player-chip')].map((c) => c.textContent.trim().slice(0, 12)), g: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.players.map((p) => p.name), sel: window.ScoreTracker.getState().selectedGame })))); throw e; } await L.sleep(700); };
      // (a) with a sheet open nothing inside the nav or the dock paints: computed visibility of every descendant, elementFromPoint at each
      //     icon centre, and a pixel check (the nav / dock rect is byte-identical with and without the nav + dock in the page)
      let IP = P;
      const iconsGone = async (label) => {
        await L.sleep(450);
        const st = await IP.evaluate(() => { const vis = []; const pts = [];
          for (const sel of ['.bottom-nav', '#v262-ctl']) { const root = document.querySelector(sel); if (!root) continue;
            for (const e of [root, ...root.querySelectorAll('*')]) { const cs = getComputedStyle(e); const r = e.getBoundingClientRect(); if (cs.display !== 'none' && cs.visibility === 'visible' && +cs.opacity > 0 && r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0) vis.push((e.tagName + '.' + String(e.className && e.className.baseVal !== undefined ? e.className.baseVal : e.className).split(' ')[0]).toLowerCase()); } }
          for (const ic of document.querySelectorAll('.bottom-nav button .icon, .bottom-nav button .icon svg, #v262-ctl .v262-btn svg')) { const r = ic.getBoundingClientRect(); if (!r.width) continue; const h = document.elementFromPoint(r.left + r.width / 2, Math.min(innerHeight - 1, r.top + r.height / 2)); if (h && h.closest('.bottom-nav, #v262-ctl')) pts.push(String(ic.className && ic.className.baseVal !== undefined ? ic.className.baseVal : ic.className)); }
          const rr = (s) => { const e = document.querySelector(s); if (!e) return null; const q = e.getBoundingClientRect(); if (!q.width || !q.height || q.top >= innerHeight) return null; const y = Math.max(0, Math.floor(q.top)); return { x: Math.max(0, Math.floor(q.left)), y, width: Math.min(innerWidth, Math.ceil(q.right)) - Math.max(0, Math.floor(q.left)), height: Math.min(innerHeight, Math.ceil(q.bottom)) - y }; };
          return { open: document.documentElement.classList.contains('tt-sheet-open'), vis, pts, clips: [rr('.bottom-nav'), rr('#v262-ctl .v262-ctl-in')].filter(Boolean) }; });
        const a = []; for (const c of st.clips) a.push(await IP.screenshot({ clip: c }));
        await IP.evaluate(() => { const s = document.createElement('style'); s.id = '__v28nonav'; s.textContent = 'html:root body .bottom-nav,html:root body #v262-ctl{display:none!important}'; document.head.appendChild(s); }); await L.sleep(120);
        const same = []; for (let i = 0; i < st.clips.length; i++) same.push(a[i].equals(await IP.screenshot({ clip: st.clips[i] })));
        await IP.evaluate(() => document.getElementById('__v28nonav').remove());
        check(T(`QA-002 / UI-001 A gate 2: ${label} open: no nav or dock element paints (icons included): computed visibility, elementFromPoint, pixels`), st.open && st.vis.length === 0 && st.pts.length === 0 && st.clips.length > 0 && same.every(Boolean), { open: st.open, vis: st.vis.slice(0, 8), pts: st.pts, same });
      };
      await start9('catan'); await play9();
      await P.click('#v27-cb-board-btn'); await iconsGone('Catan board sheet'); await P.click('#v27-cb-close'); await L.sleep(250);
      await P.click('#dice-open-btn'); await iconsGone('dice sheet'); await P.evaluate(() => window.closeDiceModal()); await L.sleep(250);
      await P.click('#v262-log'); await iconsGone('Log sheet'); await P.click('#btn-v21-end-cancel'); await L.sleep(250);
      await P.click('#v262-delete'); await iconsGone('Delete sheet'); await P.evaluate(() => document.getElementById('v262-del-cancel').click()); await L.sleep(250);
      await P.evaluate(() => { window.selectCatanPlayer && window.selectCatanPlayer(0); window.catanStep(1); }); await L.sleep(200);
      await P.click('#btn-reset-scores'); await iconsGone('themed confirm (Reset)'); await P.click('#tt-dlg-cancel'); await L.sleep(250);
      await start9('flip7'); await play9(); await P.click('#f7-target'); await iconsGone('Flip 7 options sheet'); await P.keyboard.press('Escape'); await P.evaluate(() => { const s = document.getElementById('f7-sheet'); if (s && !s.hidden) s.click(); }); await L.sleep(250);
      await start9('catan'); await P.evaluate(() => document.getElementById('v27-cb-entry').click()); await iconsGone('Catan board sheet from Setup'); await P.click('#v27-cb-close'); await L.sleep(250);
      await start9('7wonders'); await P.evaluate(() => [...document.querySelectorAll('#view-new button')].find((x) => x.checkVisibility() && /Compare Variations/i.test(x.textContent)).click()); await iconsGone('Compare Variations'); await P.keyboard.press('Escape'); await L.sleep(250);
      await P.evaluate(() => { window.showView('social'); }); await L.sleep(600);
      await P.evaluate(() => window.openMyQrModal()); await iconsGone('My QR'); await P.evaluate(() => window.closeMyQrModal()); await L.sleep(250);
      await P.evaluate(() => window.openScanQrModal()); await iconsGone('Scan QR'); await P.evaluate(() => window.closeScanQrModal()); await L.sleep(250);
      await P.evaluate(() => { window.SocialUI.switchSocialTab('groups'); window.openCreateGroup ? window.openCreateGroup() : window.SocialUI.openCreateGroupModal(); }); await iconsGone('Create Group'); await P.keyboard.press('Escape'); await L.sleep(250);
      const navBack = await P.evaluate(() => { const ic = [...document.querySelectorAll('.bottom-nav button .icon svg')]; return ic.length === 4 && ic.every((s) => getComputedStyle(s).visibility === 'visible' && s.getBoundingClientRect().width === 22); });
      check(T('gate 2: with the sheets closed the 4 nav icons paint again (22px)'), navBack);
      // (b) one 560 column on every score screen (UI-012 A), measured as the widest content block in #view-active
      const EXP = { phone402: { y: 168, w: 366 }, phone402i0: { y: 68, w: 366 }, ipadP: { y: 92, w: 444 }, ipadL: { y: 92, w: 444 }, desk: { y: 68, w: 444 } }[vp.n];
      const cols = {}; let carc = null;
      for (const g of GAMES) { await start9(g); await play9(); await P.evaluate(() => window.scrollTo(0, 0)); await L.sleep(100);
        cols[g] = await P.evaluate(() => { const v = document.getElementById('view-active'); let best = 0; for (const e of v.querySelectorAll('*')) { if (!e.checkVisibility() || e.closest('#v262-ctl')) continue; const q = e.getBoundingClientRect(); if (q.height > 150 && q.width < innerWidth - 2 && q.width > best) best = q.width; } return Math.round(best); });
        if (g === 'carcassonne') carc = await P.evaluate(() => { const q = document.querySelector('.cc-banner').getBoundingClientRect(); return { y: +(q.top + scrollY).toFixed(1), w: +q.width.toFixed(1), h: +q.height.toFixed(1) }; });
        if (g === '7wonders' && vp.w < 700) { const gap = await P.evaluate(async () => { window.scrollTo(0, document.documentElement.scrollHeight); await new Promise((r) => setTimeout(r, 150)); const lowest = Math.max(...[...document.querySelectorAll('#sw-shell *')].filter((e) => e.checkVisibility()).map((e) => e.getBoundingClientRect().bottom)); return Math.round(document.querySelector('#v262-ctl .v262-ctl-in').getBoundingClientRect().top - lowest); }); check(T('QA-017 gate 2: 7 Wonders ends 12-48px above the dock (was 116)'), gap >= 12 && gap <= 48, gap); }
      }
      if (vp.w >= 700) check(T('UI-012 A gate 2: every one of the 11 score screens is one 560px column'), Object.values(cols).every((w) => w === 560), cols);
      else check(T('gate 2: phone score columns fill the screen width minus the theme gutters (no 560 overflow)'), Object.values(cols).every((w) => w <= vp.w && w >= vp.w - 40), cols);
      check(T(`Carcassonne top unchanged vs e5a30a4: banner y ${EXP.y}, width ${EXP.w}, height 90.7`), Math.abs(carc.y - EXP.y) <= 0.5 && Math.abs(carc.w - EXP.w) <= 0.5 && Math.abs(carc.h - 90.7) <= 0.5, carc);
      // (c) Ready bar: opaque, card width, 12px radius, in every theme
      const bars = {};
      for (const g of GAMES) { await start9(g); bars[g] = await P.evaluate(() => { const c = document.getElementById('v21-sticky-cta'), s = document.getElementById('setup-screen'); const q = c.getBoundingClientRect(), w = s.getBoundingClientRect(); const m = getComputedStyle(c).backgroundColor.match(/[\d.]+/g); return { a: m.length > 3 ? +m[3] : 1, dw: Math.abs(q.width - w.width), dx: Math.abs(q.left - w.left), r: getComputedStyle(c).borderRadius }; }); }
      check(T('UI-021 / UI-018 gate 2: the Setup Ready bar is opaque, exactly card width, 12px radius, in all 11 themes'), Object.values(bars).every((x) => x.a === 1 && x.dw <= 1 && x.dx <= 1 && x.r === '12px'), bars);
      await start9('other'); const cust = await P.evaluate(() => (document.getElementById('view-new').innerText.match(/\bCustom\b/g) || []).length);
      check(T('UI-013 gate 2: Custom setup names "Custom" once'), cust === 1, cust);
      // (d) desktop Catan sheet: the note sits right under Regenerate (UI-022)
      if (vp.n === 'desk') { await start9('catan'); await play9(); await P.click('#v27-cb-board-btn'); await L.sleep(500);
        const n = await P.evaluate(() => { const r = document.getElementById('v27-cb-regen').getBoundingClientRect(), f = document.getElementById('v27-cb-fact').getBoundingClientRect(); return Math.round(f.top - r.bottom); });
        check(T('UI-022 gate 2: desktop Catan note starts 8-24px under Regenerate'), n >= 8 && n <= 24, n); await P.click('#v27-cb-close'); await L.sleep(200); }
      // (e) glyph text and stroke widths on every score screen: no visible text glyph or "+" outside the SVG icon set; every stroked control icon is 1.75
      const gl = {};
      for (const g of GAMES) { await start9(g); await play9();
        const r = await P.evaluate(() => { const G = /[\u21c5\u21bb\u21ba\u2715\u2716\u25be\u00d7]|^\s*\+(\s+[A-Za-z]|\s*$)/; const bad = [];
          for (const e of document.querySelectorAll('#view-active button, #view-active [role=button]')) { if (!e.checkVisibility() || /(^|[\s-])(key|calc)|calc-|-key\b/.test(e.className) || e.closest('#f7-cards')) continue;
            const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let t; while ((t = w.nextNode())) { if (t.parentElement.closest('.tt-sr') || !t.nodeValue.trim()) continue; if (G.test(t.nodeValue) && !/^\s*\u00d7\s*2\s*$/.test(t.nodeValue)) bad.push((e.id || e.className.split(' ')[0]) + ' "' + t.nodeValue.trim().slice(0, 12) + '"'); }
            for (const s of e.querySelectorAll('svg')) { if (!s.checkVisibility() || s.closest('.cc-meeple, .cc-olive, [class*="suit"], [class*="pip"]')) continue; const stroked = s.getAttribute('fill') === 'none' || s.getAttribute('stroke') === 'currentColor'; if (!stroked) continue; for (const k of [s, ...s.querySelectorAll('[stroke-width]')]) { const v = k.getAttribute('stroke-width'); if (v && v !== '1.75' && (k === s || +v > 1.05)) bad.push((e.id || e.className.split(' ')[0]) + ' stroke ' + v); } } }
          return bad; }); if (r.length) gl[g] = r; }
      check(T('UI-011 gate 2: no visible glyph or "+" text in score controls; stroked control icons are 1.75 on all 11 games'), Object.keys(gl).length === 0, gl);
      // (f) motion: with prefers-reduced-motion every animation and transition is instant; without it nothing loops on Play / Setup / Score
      const loops = await P.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && a.effect && a.effect.getTiming().iterations === Infinity).length);
      await P.emulateMedia({ reducedMotion: 'reduce' }); await L.sleep(100);
      const rm = await P.evaluate(() => { const d = document.createElement('div'); d.className = 'die-cube is-rolling soc-scan-line'; document.body.appendChild(d); const cs = getComputedStyle(d); const r = { an: cs.animationDuration, it: cs.animationIterationCount, tr: cs.transitionDuration }; d.remove(); return r; });
      await P.emulateMedia({ reducedMotion: 'no-preference' });
      check(T('rule 12 gate 2: no looping animation on the score screen; reduced motion makes the dice roll / scan line instant and single-run'), loops === 0 && /^0\.001s/.test(rm.an) && rm.it === '1' && rm.tr.split(',').every((x) => /0\.001s/.test(x)), { loops, rm });
      check(T('gate 2: zero console / page errors and no native dialogs'), errs.length === 0 && dialogs.length === 0, { errs: errs.slice(0, 6), dialogs });
      // (g) gate 3: the Admin drill-down (list and row detail) hides the nav and dock like every other sheet; the sign-in eyebrow is gone (UI-016)
      {
        const ctxA = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m });
        await ctxA.addInitScript(() => { sessionStorage.setItem('__social_mode', 'migrated'); sessionStorage.setItem('__admin', '1'); });
        await ctxA.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: L.fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') + '\n' + L.fs.readFileSync(path.join(__dirname, 'mock-admin.js'), 'utf8') }));
        await ctxA.route(/supabase\.co/, (r) => r.abort());
        const PA = await ctxA.newPage(); const errsA = [];
        PA.on('pageerror', (e) => errsA.push('pageerror: ' + e.message)); PA.on('console', (m) => { if (m.type() === 'error') errsA.push(m.text()); }); PA.on('dialog', (d) => { errsA.push('dialog:' + d.message()); d.dismiss(); });
        const cdpA = await ctxA.newCDPSession(PA); const insetA = () => cdpA.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top, bottom: vp.bottom, left: 0, right: 0 } });
        await insetA(); await PA.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' }); await insetA(); await L.sleep(400);
        const sub = await PA.evaluate(() => { const s = document.querySelector('.auth-subtitle'), t = document.querySelector('.auth-title'), g = document.getElementById('btn-google-signin'); return { shown: !!s && s.checkVisibility(), gap: Math.round(g.getBoundingClientRect().top - t.getBoundingClientRect().bottom) }; });
        check(T('UI-016 gate 3: sign-in card has no "Sign in to sync your games" eyebrow; title sits 16-32px above Continue with Google'), !sub.shown && sub.gap >= 16 && sub.gap <= 32, sub);
        await PA.evaluate((e) => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: 'user-admin-1', email: e } }), 'randw50' + '@gmail.com'); await L.sleep(1400);
        await PA.evaluate(() => document.getElementById('btn-open-admin').click()); await L.sleep(1000);
        const navOnStats = await PA.evaluate(() => !document.documentElement.classList.contains('tt-sheet-open') && getComputedStyle(document.querySelector('.bottom-nav')).visibility === 'visible');
        check(T('gate 3: the Admin stats page is a view, so the nav stays'), navOnStats);
        await PA.evaluate(() => { const k = document.getElementById('kpi-games-total'); (k.closest('[data-v25-box], button, [role=button], .v20-kpi') || k).click(); }); await L.sleep(1000);
        IP = PA; await iconsGone('Admin drill-down list');
        await PA.evaluate(() => { const x = document.querySelector('#v25-admin-rows > *'); x && (x.querySelector('button') || x).click(); }); await L.sleep(700);
        const det = await PA.evaluate(() => { const d = document.getElementById('v25-admin-detail'); return !!d && d.checkVisibility(); });
        await iconsGone('Admin drill-down row detail'); IP = P;
        await PA.keyboard.press('Escape'); await L.sleep(300); if (await PA.evaluate(() => !document.getElementById('v25-admin-drill').hidden)) { await PA.keyboard.press('Escape'); await L.sleep(300); }
        await L.sleep(300);
        const back = await PA.evaluate(() => { const ic = [...document.querySelectorAll('.bottom-nav button .icon svg')]; return { drill: !document.getElementById('v25-admin-drill').hidden, open: document.documentElement.classList.contains('tt-sheet-open'), icons: ic.length === 4 && ic.every((x) => getComputedStyle(x).visibility === 'visible') }; });
        check(T('gate 3: Admin row detail opened; closing the drill-down brings the nav icons back'), det && !back.drill && !back.open && back.icons, { det, back });
        check(T('gate 3: Admin flow has zero console / page errors and no native dialogs'), errsA.length === 0, errsA.slice(0, 6));
        await ctxA.close();
      }
      await ctx9.close();
    }
    await ctx.close();
  }
  await b.close(); server.close();
  console.log(results.join('\n')); console.log(failed ? `\n${failed} FAILED` : '\nALL PASSED'); process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error(e); try { server.close(); } catch (_) {} process.exit(2); });
