// TallyIt v27: History detail footer contrast (dice line, Delete game, Link players).
// Usage: NODE_PATH=<puppeteer-core> node pwtest/v27_hist_contrast.js <game_tracker.html>
// Asserts WCAG 4.5:1 for all three elements on all 11 games at 402@3x, 390@3x, iPad 820x1180@2x, and 1440 desktop.
// Seeds include sharedGameId + unlinked guests so the owner "Link players" control is present.
const puppeteer = require('puppeteer-core');
const FILE = process.argv[2];
if (!FILE) { console.error('usage: node v27_hist_contrast.js <game_tracker.html>'); process.exit(1); }
const GAMES = [
  { key: 'flip7', id: 'flip7_c' }, { key: '7wonders', id: '7wonders_c' }, { key: 'carcassonne', id: 'carcassonne_c' },
  { key: 'catan', id: 'catan_c' }, { key: 'ohhell', id: 'ohhell_c' }, { key: 'hearts', id: 'hearts_c' },
  { key: 'nertz', id: 'nertz_c' }, { key: 'rummikub', id: 'rummikub_c' }, { key: 'qwirkle', id: 'qwirkle_c' },
  { key: 'spoons', id: 'spoons_c' }, { key: 'other', id: 'other_c' },
];
const VPS = [
  { n: 'phone402', width: 402, height: 874, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { n: 'phone390', width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  { n: 'ipadP', width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { n: 'desk', width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
];
const MIN = 4.5;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const uuid = (n) => '00000000-0000-4000-8000-' + String(100000000000 + n).slice(-12);
const HIST = GAMES.map((g, i) => ({
  id: g.id, type: g.key, version: 'Standard', target: 100,
  startTime: new Date(Date.now() - (i + 1) * 86400000).toISOString(),
  endTime: new Date(Date.now() - i * 86400000).toISOString(),
  winner: 'Rand', createdBy: 'u1', sharedGameId: uuid(i + 1),
  players: [{ name: 'Rand', score: 10, isWinner: true, userId: 'u1' }, { name: 'Sam', score: 7 }],
  rounds: [], meta: { diceStats: { totalRolls: 17, counts: { 7: 5 } } },
}));

(async () => {
  const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'] });
  let passes = 0, fails = 0;
  const lines = [];
  const note = (ok, msg, extra) => {
    lines.push((ok ? '  PASS ' : '  FAIL ') + msg + (!ok && extra ? '  :: ' + JSON.stringify(extra) : ''));
    if (ok) passes++; else fails++;
  };
  for (const vp of VPS) {
    const p = await b.newPage();
    await p.setViewport(vp);
    await p.goto('file://' + FILE, { waitUntil: 'load' });
    await p.evaluate((h) => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('gst_cache', JSON.stringify({ userId: 'u1', players: ['Rand', 'Sam'], history: h, pendingSync: false })); }, HIST);
    await p.reload({ waitUntil: 'load' }); await sleep(800);
    await p.evaluate(() => {
      window.onAuthSignedOut = function () {};
      const st = document.createElement('style'); st.textContent = '#app-shell,#app-shell[hidden],#app-shell.auth-hidden,#app-shell.hidden{display:block!important}#login-view{display:none!important}'; document.head.appendChild(st);
      const lv = document.getElementById('login-view'); if (lv) { lv.hidden = true; lv.classList.add('auth-hidden'); }
      const a = document.getElementById('app-shell'); a.hidden = false; a.classList.remove('hidden', 'auth-hidden'); a.style.display = 'block';
      window.onAuthReady({ id: 'u1', email: 'rand@example.com', user_metadata: { full_name: 'Rand' } });
    });
    await p.evaluate(() => {
      const U = { id: 'u1', email: 'rand@example.com' };
      window.ScoreAuth = window.ScoreAuth || {}; window.ScoreAuth.getUser = async () => U;
      window.sb = { auth: { getSession: async () => ({ data: { session: { user: U } } }), onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }) },
        from() { const q = {}; ['select','eq','neq','in','order','limit','maybeSingle','single','delete','insert','update','or','is','gte','lte','range','upsert'].forEach((m) => { q[m] = () => q; }); q.then = (res) => res({ data: null, error: { code: 'STUB' } }); return q; },
        channel() { return { on() { return this; }, subscribe() { return this; } }; }, removeChannel() {},
        async rpc() { return { data: { ok: true, favorites: [] } }; }
      };
      if (window.TallyItV26Backend && window.TallyItV26Backend.clearCache) window.TallyItV26Backend.clearCache();
    });
    await sleep(400);
    await p.evaluate(() => window.showView('history')); await sleep(500);
    lines.push(`\n===== ${vp.n} ${vp.width}x${vp.height}@${vp.deviceScaleFactor}x =====`);
    for (const g of GAMES) {
      await p.evaluate((id) => { const c = document.querySelector(`.v27-hl-card[data-game-id="${id}"]`); if (c) c.scrollIntoView({ block: 'center' }); }, g.id);
      await sleep(120);
      await p.click(`.v27-hl-card[data-game-id="${g.id}"]`);
      await sleep(700);
      await p.evaluate(() => { const el = document.querySelector('#v26-hist-sheet .v26-hist-dice, #v26-hist-sheet .v26-hist-del'); if (el) el.scrollIntoView({ block: 'center' }); });
      await sleep(200);
      const m = await p.evaluate(() => {
        const lin = (c) => { c = c / 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        const lum = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
        const parse = (s) => { const m = String(s).match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([0-9.]+))?\)/); return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] == null ? 1 : Number(m[4])] : null; };
        const hex = ([r, g, b]) => '#' + [r, g, b].map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
        const contrast = (a, b) => { const L1 = lum(a), L2 = lum(b); const hi = Math.max(L1, L2), lo = Math.min(L1, L2); return (hi + 0.05) / (lo + 0.05); };
        const composite = (fg, bg) => { const a = fg[3]; if (a >= 0.995) return fg.slice(0, 3); return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)); };
        const effectiveBg = (el) => {
          let acc = null;
          for (let n = el; n && n !== document.documentElement; n = n.parentElement) {
            const c = parse(getComputedStyle(n).backgroundColor);
            if (!c || c[3] === 0) continue;
            acc = acc ? composite(c, acc) : (c[3] >= 0.995 ? c.slice(0, 3) : composite(c, [0, 0, 0]));
            if (c[3] >= 0.995) break;
          }
          return acc || [0, 0, 0];
        };
        const measure = (sel) => {
          const el = document.querySelector('#v26-hist-sheet ' + sel);
          if (!el) return null;
          const fgA = parse(getComputedStyle(el).color), bg = effectiveBg(el), fg = composite(fgA, bg);
          return { fg: hex(fg), bg: hex(bg), ratio: Math.round(contrast(fg, bg) * 100) / 100 };
        };
        return { dice: measure('.v26-hist-dice'), del: measure('.v26-hist-del'), link: measure('.v24-link-trigger'), open: !!(document.getElementById('v26-hist-sheet') && !document.getElementById('v26-hist-sheet').hidden) };
      });
      note(m.open && m.dice && m.del && m.link, `${vp.n} ${g.key}: detail footer present (dice, Delete, Link players)`, m);
      if (m.dice) note(m.dice.ratio >= MIN, `${vp.n} ${g.key}: dice line contrast ${m.dice.ratio} (>= ${MIN})`, m.dice);
      if (m.del) note(m.del.ratio >= MIN, `${vp.n} ${g.key}: Delete game contrast ${m.del.ratio} (>= ${MIN})`, m.del);
      if (m.link) note(m.link.ratio >= MIN, `${vp.n} ${g.key}: Link players contrast ${m.link.ratio} (>= ${MIN})`, m.link);
      else note(false, `${vp.n} ${g.key}: Link players missing`, m);
      await p.keyboard.press('Escape'); await sleep(280);
    }
    await p.close();
  }
  await b.close();
  const head = `v27 History footer contrast  ${passes} passed, ${fails} failed`;
  console.log(head + '\n' + lines.join('\n'));
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
