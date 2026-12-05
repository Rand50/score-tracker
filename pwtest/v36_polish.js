// v36 polish: Spoons top row (no band), History detail app font, delete-account title with a simulated keyboard (window.visualViewport),
// control font longhands (dice, Friends Retry, themed dialog input), Refresh spinner under prefers-reduced-motion.
//   PORT=56470 node v36_polish.js         (ROOT defaults to the repo root)
const path = require('path'); const fs = require('fs');
const L = require('./lib262.js'); const chromePath = require('./chrome_path'); const T = require('./v30_seed.js');
const ROOT = process.env.ROOT || path.join(__dirname, '..'); const PORT = Number(process.env.PORT || 56470);
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, 'mock-v30.js'), 'utf8');
const results = []; let failed = 0;
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 500) : ''}`); if (!c) failed++; };
const VPS = [
  { n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34, kb: 336 },
  { n: 'phone402i0', w: 402, h: 874, s: 3, m: true, top: 0, bottom: 34, kb: 336 },
  { n: 'phone375', w: 375, h: 667, s: 2, m: true, top: 20, bottom: 0, kb: 291 },
  { n: 'ipadP', w: 820, h: 1180, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'ipadL', w: 1180, h: 820, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'desk', w: 1440, h: 900, s: 1, m: false, top: 0, bottom: 0 },
].filter((v) => !process.env.ONLY || process.env.ONLY.split(',').includes(v.n));
const THEMED = ['7wonders', 'catan', 'ohhell', 'hearts', 'nertz', 'spoons'];
const day = (n) => new Date(Date.now() - n * 86400000).toISOString();
const HIST = THEMED.map((g, i) => ({ id: 'H_' + g, type: g, gameName: g, version: 'Standard', target: 100, startTime: day(i + 3), endTime: day(i + 3), winner: 'Rand',
  players: [{ name: 'Rand', score: 10, isWinner: true }, { name: 'Audrey', score: 7, isWinner: false }], rounds: [] }));
function initMock() {
  const mock = { canDeleteAccount: async () => ({ ok: true, allowed: true }), downloadMyData: async () => ({ ok: true, filename: 'x.json' }), exportMyData: async () => ({ ok: true, data: {} }),
    deleteAccount: async () => ({ ok: false, error: 'network' }), clearLocalData: () => 0, isMigrationReady: () => null, FUNCTION_NAME: 'delete-account' };
  Object.defineProperty(window, 'TallyItAccount', { configurable: true, get: () => mock, set: () => {} });
  // a real on-screen keyboard shrinks window.visualViewport and leaves innerHeight alone: simulate exactly that
  const ls = { resize: [], scroll: [] }; let h = null;
  const fake = { get height() { return h == null ? window.innerHeight : h; }, get width() { return window.innerWidth; }, offsetTop: 0, offsetLeft: 0, pageTop: 0, pageLeft: 0, scale: 1,
    addEventListener(t, f) { (ls[t] = ls[t] || []).push(f); }, removeEventListener(t, f) { ls[t] = (ls[t] || []).filter((x) => x !== f); } };
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake });
  window.__setKb = (k) => { h = k ? window.innerHeight - k : null; ls.resize.forEach((f) => f({ type: 'resize' })); };
}
async function open(b, vp, reduced) {
  const ctx = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m, reducedMotion: reduced ? 'reduce' : 'no-preference' });
  await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
  await ctx.addInitScript(T.init, [T.feedSeed(), true, true]);
  await ctx.addInitScript(({ hist, me }) => { localStorage.setItem('gst_cache', JSON.stringify({ userId: me, players: ['Rand', 'Audrey', 'Scripps'], history: hist, pendingSync: false, updatedAt: new Date().toISOString() })); }, { hist: HIST, me: T.ME });
  await ctx.addInitScript(initMock);
  await ctx.addInitScript(() => { window.__slow = 1; });
  const P = await ctx.newPage(); const errs = [];
  P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('dialog', (d) => d.dismiss());
  const cdp = await ctx.newCDPSession(P); const inset = () => cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top, bottom: vp.bottom, left: 0, right: 0 } });
  await inset(); await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' }); await inset();
  await P.evaluate((u) => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: u, email: 'rand@example.com' } }), T.ME); await L.sleep(1500);
  return { ctx, P, errs };
}
const font = (P, sel) => P.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const cs = getComputedStyle(e), r = e.getBoundingClientRect(), pf = getComputedStyle(e.parentElement).fontFamily;
  return { size: cs.fontSize, weight: cs.fontWeight, family: cs.fontFamily, parentFamily: pf, h: Math.round(r.height * 10) / 10, w: Math.round(r.width * 10) / 10 }; }, sel);
const noSideways = (P) => P.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1 && document.body.scrollWidth <= innerWidth + 1);

(async () => {
  const srv = L.serve(ROOT, PORT);
  const b = await L.chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox', '--hide-scrollbars'] });
  try {
    for (const vp of VPS) {
      const { ctx, P, errs } = await open(b, vp, false); const N = (s) => `[${vp.n}] ${s}`;

      // ---- 2. History detail: app font stack for headings, names, scores in every themed sheet ----
      for (const g of THEMED) {
        await P.evaluate(() => window.showView('history')); await L.sleep(450);
        await P.evaluate((id) => { const c = document.querySelector(`[data-id="${id}"], [data-game-id="${id}"], [data-local-id="${id}"]`); if (c) { c.scrollIntoView({ block: 'center' }); c.click(); } }, 'H_' + g); await L.sleep(700);
        const f = await P.evaluate(() => { const sh = document.querySelector('#v26-hist-sheet'); if (!sh) return null; const q = (s) => { const e = sh.querySelector(s); return e ? getComputedStyle(e).fontFamily : null; };
          return { open: !sh.hidden, sheet: getComputedStyle(sh).fontFamily, title: q('.v26-hist-title'), game: q('.v26-hist-game'), winner: q('.v26-hist-winner-v'), score: q('.v26-hist-score') }; });
        const ok = f && f.open && [f.title, f.game, f.winner, f.score].every((x) => x === null || (!/Georgia|Times|serif\s*$/i.test(x.replace(/sans-serif/gi, '')) && x === f.sheet));
        check(N(`History detail ${g}: title, game name, winner and scores use the sheet's app font (no serif)`), !!ok, f);
        await P.keyboard.press('Escape'); await L.sleep(250);
        await P.evaluate(() => { const x = document.querySelector('#v26-hist-sheet:not([hidden]) [aria-label^="Close"]'); x && x.click(); }); await L.sleep(150);
      }

      // ---- 4. dice: the shorthand `font: .. inherit` was dropped, so these were 13.33px/400 ----
      await T.start(P, 'catan', ['Audrey', 'Kit']); await L.sleep(400); await P.click('#dice-open-btn'); await L.sleep(400);
      const roll = await font(P, '.dice-roll-btn'), phys = await font(P, '.dice-phys-btn'), foot = await font(P, '.dice-foot-btn');
      check(N('Roll Dice 16px / 700, still >= 44px tall, family unchanged'), roll && roll.size === '16px' && roll.weight === '700' && roll.h >= 44 && roll.family === roll.parentFamily, roll);
      check(N('dice number buttons 14px / 700, >= 44px, family unchanged'), phys && phys.size === '14px' && phys.weight === '700' && phys.h >= 44 && phys.w >= 44 && phys.family === phys.parentFamily, phys);
      check(N('dice foot buttons (Undo Roll, ...) 14px / 600, >= 44px, family unchanged'), foot && foot.size === '14px' && foot.weight === '600' && foot.h >= 44 && foot.family === foot.parentFamily, foot);
      check(N('dice sheet: no sideways scroll'), await noSideways(P));
      await P.evaluate(() => window.closeDiceModal && window.closeDiceModal()); await L.sleep(200);
      try { await P.evaluate(() => { while (window.ScoreTracker.listOpenGames().length) window.discardGame(); }); } catch (_) {}

      // ---- 4. Friends Retry ----
      await P.evaluate(() => window.showView('social')); await L.sleep(900);
      await P.evaluate(() => { const t = document.getElementById('soc-tab-friends'); if (t) t.click(); const e = document.getElementById('soc-error-banner'); e.hidden = false; e.classList.remove('hidden'); }); await L.sleep(300);
      const retry = await font(P, '#soc-error-banner .soc-state-retry');
      check(N('Friends Retry 12px / 600, >= 44px tall, family unchanged'), retry && retry.size === '12px' && retry.weight === '600' && retry.h >= 44 && retry.family === retry.parentFamily, retry);
      await P.evaluate(() => { document.getElementById('soc-error-banner').hidden = true; });

      // ---- 5. Refresh spinner, normal motion: still spins ----
      await P.evaluate(() => { const t = document.getElementById('soc-tab-feed'); if (t) t.click(); }); await L.sleep(400);
      await P.evaluate(() => { window.TallyItV30Feed._state.st = 'loading'; }); await P.evaluate(() => window.TallyItV30Feed.sync()); await L.sleep(300);
      const spin = await P.evaluate(() => { const bt = document.querySelector('.v30-fd-refresh.is-loading'); if (!bt) return null; const cs = getComputedStyle(bt.querySelector('svg')); return { anim: cs.animationName, iter: cs.animationIterationCount, op: cs.opacity }; });
      check(N('Feed Refresh, normal motion: the loading icon still spins (socSpin, infinite)'), spin && spin.anim === 'socSpin' && spin.iter === 'infinite' && spin.op === '1', spin);
      await P.evaluate(() => { window.TallyItV30Feed._state.st = 'idle'; });

      // ---- 4. themed dialog input (Rummikub, Add player) ----
      await P.evaluate(() => { window.discardGame && window.discardGame(); window.showView('new'); window.quickStart('rummikub'); }); await L.sleep(500);
      await P.evaluate(() => { for (const nm of ['Rand', 'Audrey']) { const i = document.getElementById('new-player-name'); if (i) { i.value = nm; window.addPlayer(); } } }); await L.sleep(300);
      await P.evaluate(() => window.startGame()); await L.sleep(800);
      await P.evaluate(() => document.getElementById('rk-add-player').scrollIntoView({ block: 'center' })); await P.click('#rk-add-player'); await L.sleep(400);
      const dlg = await font(P, '#tt-dlg-input');
      check(N('themed dialog input 16px / 500 (no iOS zoom), app sans family, >= 44px'), dlg && dlg.size === '16px' && dlg.weight === '500' && dlg.h >= 44 && /apple-system/.test(dlg.family) && !/serif\s*$/.test(dlg.family.replace(/sans-serif/g, '')), dlg);
      await P.keyboard.press('Escape'); await L.sleep(200);

      // ---- 1. Spoons: no solid band, first control at or below the 112px line on iPhone ----
      if (!vp.only) {
        await P.evaluate(() => { window.discardGame && window.discardGame(); window.showView('new'); window.quickStart('spoons'); }); await L.sleep(500);
        await P.evaluate(() => { for (const nm of ['Rand', 'Audrey', 'Scripps']) { const i = document.getElementById('new-player-name'); if (i) { i.value = nm; window.addPlayer(); } } }); await L.sleep(300);
        await P.evaluate(() => window.startGame()); await L.sleep(900);
        const spState = await P.evaluate(() => ({ v: (document.querySelector('#app-shell .view.active') || {}).id, t: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.type }));
        check(N('Spoons score screen is open'), spState.t === 'spoons' && spState.v === 'view-active', spState);
        const sp = await P.evaluate(() => { const tb = document.querySelector('.sp-topbar'); const cs = getComputedStyle(tb), r = tb.getBoundingClientRect();
          const ctl = [...tb.querySelectorAll('button')].filter((e) => e.checkVisibility()).map((e) => Math.round(e.getBoundingClientRect().top * 10) / 10);
          const bad = [...document.querySelectorAll('body *')].filter((e) => { const c = getComputedStyle(e); return (c.position === 'fixed' || c.position === 'sticky') && e.checkVisibility() && e.getBoundingClientRect().top <= 0.5 && e.getBoundingClientRect().width >= 0.8 * innerWidth && e.getBoundingClientRect().height < 0.9 * innerHeight && c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent'; }).map((e) => e.tagName + '.' + String(e.className).slice(0, 20));
          return { pos: cs.position, bg: cs.backgroundColor, bgImg: cs.backgroundImage, bt: cs.borderBottomWidth, shadow: cs.boxShadow, ctl, height: Math.round(r.height * 10) / 10, bad, sat: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--tt-sat-c')) || null, top: r.top }; });
        check(N('Spoons top row: not sticky, no fill, no border, no shadow (the gingham runs through the status bar)'), sp.pos === 'relative' && sp.bg === 'rgba(0, 0, 0, 0)' && sp.bgImg === 'none' && sp.bt === '0px' && sp.shadow === 'none', sp);
        check(N('Spoons: no fixed/sticky opaque band touching the top'), sp.bad.length === 0, sp.bad);
        // with the v262 controls dock on, Play / End are hidden (the dock has Leave and Log); the row still reserves 12px + --tt-sat-c so the spoon starts below the line
        if (vp.top > 30) check(N('Spoons: the top row reserves 112px (Play / End, when shown, start at or below it)'), sp.height >= 111.5 && sp.ctl.every((y) => y >= 111.5), sp);
        check(N('Spoons: no sideways scroll'), await noSideways(P));
        await P.evaluate(() => { window.discardGame && window.discardGame(); }); await L.sleep(200);
      }

      // ---- 3. delete-account sheet with the keyboard open ----
      await P.evaluate(() => window.showView('social')); await L.sleep(700);
      await P.evaluate(() => { const t = document.getElementById('soc-tab-friends'); if (t) t.click(); }); await L.sleep(300);
      await P.click('#ad-entry-profile'); await L.sleep(350);
      const geo = () => P.evaluate(() => { const t = document.getElementById('ad-title').getBoundingClientRect(), c = document.querySelector('#ad-modal .ad-card').getBoundingClientRect(), i = document.getElementById('ad-input').getBoundingClientRect(), a = document.querySelector('#ad-modal .ad-actions').getBoundingClientRect(), k = window.visualViewport.height;
        const hit = document.elementFromPoint(t.left + 40, t.top + t.height / 2); const cs = getComputedStyle(document.getElementById('ad-title'));
        return { vvH: k, title: [Math.round(t.top * 10) / 10, Math.round(t.bottom * 10) / 10], card: [Math.round(c.top), Math.round(c.bottom)], input: [Math.round(i.top), Math.round(i.bottom)], actions: [Math.round(a.top), Math.round(a.bottom)],
          titleHit: hit && (hit.id || hit.className), clipped: t.top < c.top - 0.5 || t.bottom > c.bottom + 0.5 }; });
      const sheetOpen = await P.evaluate(() => !document.getElementById('ad-modal').hidden);
      check(N('delete-account sheet opens'), sheetOpen);
      const g0 = await geo();
      check(N('no keyboard: title fully inside the card, not clipped'), !g0.clipped && g0.titleHit === 'ad-title', g0);
      if (vp.kb) {
        await P.fill('#ad-input', 'DELETE'); await P.evaluate((k) => window.__setKb(k), vp.kb); await L.sleep(600);
        const g1 = await geo(); const lim = vp.h - vp.kb;
        check(N(`keyboard ${vp.kb}px (visualViewport ${g1.vvH}px): title fully visible inside the card and on top`), !g1.clipped && g1.titleHit === 'ad-title' && g1.title[0] >= g1.card[0] && g1.title[1] <= lim, g1);
        check(N('keyboard: DELETE field and both buttons above the keyboard, field not under the title or the button bar'), g1.input[1] <= g1.actions[0] && g1.input[0] >= g1.title[1] && g1.actions[1] <= lim, g1);
        await P.evaluate(() => { const c = document.querySelector('#ad-modal .ad-card'); c.scrollTop = c.scrollHeight; }); await L.sleep(250);
        const g2 = await geo(); check(N('keyboard, card scrolled to the end: title still fully visible'), !g2.clipped && g2.titleHit === 'ad-title', g2);
        await P.evaluate(() => { document.querySelector('#ad-modal .ad-card').scrollTop = 0; }); await L.sleep(250);
        const g3 = await geo(); check(N('keyboard, card scrolled to the top: title fully visible'), !g3.clipped && g3.title[0] >= g3.card[0] - 0.5, g3);
        await P.evaluate(() => window.__setKb(0)); await L.sleep(300);
        const g4 = await geo(); check(N('keyboard closed again: layout back, title not clipped'), !g4.clipped && g4.card[1] >= g4.actions[1], g4);
      }
      check(N('no sideways scroll with the sheet open'), await noSideways(P));
      check(N('no page errors'), errs.length === 0, errs);
      await ctx.close();
    }

    // ---- 5. Refresh spinner under prefers-reduced-motion (emulated), Feed and Friends ----
    for (const vp of [{ n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34 }, { n: 'desk', w: 1440, h: 900, s: 1, m: false, top: 0, bottom: 0 }]) {
      const { ctx, P, errs } = await open(b, vp, true); const N = (s) => `[${vp.n}] ${s}`;
      const rm = await P.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
      check(N('reduced motion is emulated'), rm);
      await P.evaluate(() => window.showView('new')); await L.sleep(200); await P.evaluate(() => window.showView('social')); await L.sleep(1500);
      await P.evaluate(() => { const t = document.getElementById('soc-tab-feed'); if (t) t.click(); }); await L.sleep(400);
      await P.evaluate(() => { window.TallyItV30Feed._state.st = 'loading'; }); await P.evaluate(() => window.TallyItV30Feed.sync()); await L.sleep(400);
      const f = await P.evaluate(() => { const bt = document.querySelector('.v30-fd-refresh.is-loading'); if (!bt) return null; const cs = getComputedStyle(bt.querySelector('svg')), cb = getComputedStyle(bt);
        return { anim: cs.animationName, op: cs.opacity, border: cb.borderTopStyle, busy: bt.getAttribute('aria-busy'), status: (document.querySelector('.v30-fd-status') || {}).textContent, h: Math.round(bt.getBoundingClientRect().height) }; });
      check(N('Feed Refresh loading, reduced motion: no animation'), f && f.anim === 'none', f);
      check(N('Feed Refresh loading, reduced motion: still reads as loading without motion (dim icon, dashed button, aria-busy, "Updating…")'), f && Number(f.op) < 1 && f.border === 'dashed' && f.busy === 'true' && /Updating/.test(f.status), f);
      check(N('Feed Refresh keeps its 44px target'), f && f.h >= 44, f);
      await P.evaluate(() => document.querySelector('.v30-fd-refresh').classList.remove('is-loading')); await L.sleep(200);
      const idle = await P.evaluate(() => { const bt = document.querySelector('.v30-fd-refresh'); const cs = getComputedStyle(bt.querySelector('svg')); return { cls: bt.className, op: cs.opacity, border: getComputedStyle(bt).borderTopStyle }; });
      check(N('Feed Refresh idle, reduced motion: normal look'), !/is-loading/.test(idle.cls) && idle.op === '1' && idle.border !== 'dashed', idle);
      const fr = await P.evaluate(() => { const bt = document.getElementById('btn-refresh-social'); bt.classList.add('is-loading'); const cs = getComputedStyle(bt.querySelector('svg')); const o = { anim: cs.animationName, op: cs.opacity }; bt.classList.remove('is-loading'); return o; });
      check(N('Friends Refresh loading, reduced motion: no animation, dim icon'), fr.anim === 'none' && Number(fr.op) < 1, fr);
      await P.evaluate(() => { window.TallyItV30Feed._state.st = 'idle'; });
      check(N('no page errors'), errs.length === 0, errs);
      await ctx.close();
    }
  } catch (e) { check('test run completed without exception', false, String(e && e.stack || e)); } finally { await b.close(); srv.close(); }
  console.log(results.join('\n')); console.log(failed ? `${failed} FAILED of ${results.length}` : `ALL ${results.length} PASSED`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
