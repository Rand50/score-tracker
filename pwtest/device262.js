// v26.2: uniform Leave/Log/Delete bar + safe-area clearance, every game, 6 viewports, real CDP safe-area insets
const path = require('path');
const L = require('./lib262.js');
const chromePath = require('./chrome_path');
const OUT = process.env.OUT || path.join(__dirname, 'v262dev');
L.fs.mkdirSync(OUT, { recursive: true });
const GAMES = ['flip7', '7wonders', 'carcassonne', 'catan', 'ohhell', 'hearts', 'nertz', 'rummikub', 'qwirkle', 'spoons', 'other'];
const LEGACY = ['oh-btn-home', 'oh-btn-end', 'ht-btn-home', 'ht-btn-end', 'qw-btn-home', 'qw-btn-end', 'sp-btn-home', 'sp-btn-end', 'sw-btn-back', 'sw-btn-finish', 'cc-finish', 'btn-save-catan', 'rk-finish', 'sp-btn-finish', 'nz-finish', 'gen-save', 'gen-leave'];
const results = []; let failed = 0;
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 500) : ''}`); if (!c) failed++; };
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const FULLFLOW = (n) => n === 'phone402' || n === 'desk' || n === 'ipadP';
let server;
(async () => {
  server = L.serve(process.env.ROOT || path.join(__dirname, '..'), 54410);
  const b = await L.chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox', '--hide-scrollbars'] });
  for (const vp of L.VPS) {
    if (only && !only.includes(vp.n)) continue;
    const T = (s) => `[${vp.n}] ${s}`;
    const { ctx, P, errs } = await L.open(b, vp, 54410);
    const shot = async (name, opts) => P.screenshot({ path: `${OUT}/${vp.n}_${name}.png`, ...(opts || {}) });
    // v26.2.1 blur line: iOS 26/27 blur the top ~112px of a black-translucent Home Screen app (the background may run through it; controls may not).
    // On a phone status bar (inset >= 44) the top of EVERY visible interactive element must be at or below BLUR_LINE at scroll 0.
    const blurCheck = async (label, within) => {
      if (vp.top < 44) return;
      await P.evaluate(() => window.scrollTo(0, 0)); await L.sleep(60);
      const lo = await P.evaluate(([line, within]) => {
        const SEL = 'button,input:not([type=hidden]),select,textarea,a[href],[role=button],[role=option],[role=tab],summary,[tabindex]:not([tabindex="-1"]),#v262-ctl .v262-ctl-in';
        const root = within ? document.querySelector(within) : document; const out = [];
        if (!root) return out;
        for (const e of root.querySelectorAll(SEL)) {
          if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) || e.closest('[inert]') || getComputedStyle(e).pointerEvents === 'none') continue;
          const r = e.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.top >= line) continue;
          out.push(`${e.tagName.toLowerCase()}#${e.id}.${(typeof e.className === 'string' ? e.className : '').slice(0, 28)} top=${Math.round(r.top * 10) / 10}`);
        } return out.slice(0, 8);
      }, [L.BLUR_LINE - 0.5, within || null]);
      check(T(`${label}: every interactive element starts at or below the ${L.BLUR_LINE}px blur line (inset ${vp.top})`), lo.length === 0, lo);
    };
    const probeTop = async (label, within) => {
      // anything visible (text, button, image, input) sitting inside the status-bar inset at scroll 0 is a failure
      await P.evaluate(() => window.scrollTo(0, 0)); await L.sleep(120);
      const m = await P.evaluate(([sat, within]) => {
        const out = [];
        const els = [...(within ? document.querySelector(within).querySelectorAll('*') : document.querySelectorAll('button, a, input, select, textarea, img, h1, h2, h3, h4, p, span, div, label, li'))];
        for (const e of els) {
          const cs = getComputedStyle(e); if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;
          const r = e.getBoundingClientRect(); if (r.width < 4 || r.height < 4) continue;
          if (r.top >= sat - 0.5 || r.bottom <= 0) continue;
          if (cs.position === 'fixed' && e.children.length === 0 && !(e.textContent || '').trim() && e.tagName !== 'IMG') continue;
          const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
          const isCtl = /^(BUTTON|A|INPUT|SELECT|TEXTAREA|IMG)$/.test(e.tagName);
          if (!own && !isCtl) continue;
          // ignore anything in an ancestor that is a modal/overlay scrim not on this screen or clipped by overflow
          out.push(`${e.tagName}#${e.id}.${(e.className + '').slice(0, 30)}@${Math.round(r.top)}`);
        }
        return out.slice(0, 6);
      }, [vp.top, within]);
      check(T(`${label}: nothing visible inside the ${vp.top}px status-bar inset`), m.length === 0, m);
      await blurCheck(label, within);
    };
    const probeLayout = async (label) => {
      const m = await P.evaluate((sab) => {
        const W = innerWidth, H = innerHeight, sw = document.documentElement.scrollWidth, bsw = document.body.scrollWidth;
        const nav = document.querySelector('.bottom-nav'); let navOk = true, navBottom = null;
        if (nav && getComputedStyle(nav).display !== 'none') { for (const bt of nav.querySelectorAll('button')) { const r = bt.getBoundingClientRect(); if (r.width > 0 && r.bottom > H - sab + 1) navOk = false; navBottom = r.bottom; } }
        return { W, H, sw, bsw, navOk, navBottom };
      }, vp.bottom);
      check(T(`${label}: no sideways scroll (${m.sw}/${m.W})`), m.sw <= m.W && m.bsw <= m.W, m);
      check(T(`${label}: bottom nav buttons clear the ${vp.bottom}px home-indicator inset`), m.navOk, m);
    };
    // ---------- Play / History / Friends / Tracker ----------
    await probeTop('play'); await probeLayout('play'); await shot('play');
    const tile = await P.evaluate(() => { const c = [...document.querySelectorAll('#view-new .game-card')].find((x) => /Spoons/.test(x.textContent)); const im = c && c.querySelector('img.game-art'); const n = [...document.querySelectorAll('#view-new .game-card')].find((x) => /Nertz/.test(x.textContent)).querySelector('img.game-art'); if (!im) return null; im.scrollIntoView({ block: 'center' }); const r = im.getBoundingClientRect(), rn = n.getBoundingClientRect(); return { src: im.getAttribute('src'), nw: im.naturalWidth, nh: im.naturalHeight, w: r.width, h: r.height, nwid: rn.width, nhei: rn.height, fit: getComputedStyle(im).objectFit, nfit: getComputedStyle(n).objectFit, dpr: devicePixelRatio, complete: im.complete, svgText: null }; });
    if (tile) { tile.emb = await P.evaluate(async (src) => { const t = await (await fetch(src)).text(); const m = t.match(/href="(data:image\/webp;base64,[^"]+)"/); if (!m) return null; return await new Promise((res) => { const i = new Image(); i.onload = () => res({ w: i.naturalWidth, h: i.naturalHeight }); i.onerror = () => res(null); i.src = m[1]; }); }, tile.src); }
    check(T('Spoons tile is the new photo art (svg wrapper, embedded 1260x1560 webp), loaded'), tile && /spoons\.svg$/.test(tile.src) && tile.complete && tile.emb && tile.emb.w === 1260 && tile.emb.h === 1560, tile);
    check(T('Spoons tile box matches the Nertz tile box and object-fit'), tile && Math.abs(tile.w - tile.nwid) < 1 && Math.abs(tile.h - tile.nhei) < 1 && tile.fit === tile.nfit, tile);
    check(T(`Spoons tile is sharp at ${vp.s}x (embedded ${tile && tile.emb && tile.emb.w}px >= ${tile && Math.round(tile.w * vp.s)} device px)`), tile && tile.emb && tile.emb.w >= tile.w * vp.s, tile);
    await L.sleep(200); await shot('play_spoons_tile');
    for (const v of ['history', 'social', 'active']) {
      await P.evaluate((v) => window.showView(v), v); await L.sleep(450);
      const lab = v === 'social' ? 'friends' : v === 'active' ? 'tracker-empty' : v;
      await probeTop(lab); await probeLayout(lab); await shot(lab);
    }
    // ---------- iOS top (v26.2.1): black-translucent stays, background runs edge to edge, no guessed top padding, controls below the blur line ----------
    { const mt = await P.evaluate(() => { const m = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]'); const cs = getComputedStyle(document.documentElement);
        return { vf: /viewport-fit=cover/.test((document.querySelector('meta[name=viewport]') || {}).content || ''), meta: m ? m.getAttribute('content') : null, fb: document.documentElement.style.getPropertyValue('--tt-sat-fb'), fbClass: document.documentElement.classList.contains('v262-sat-fallback'), sat: cs.getPropertyValue('--tt-sat').trim(), satPx: (() => { const d = document.createElement('div'); d.style.cssText = 'position:fixed;top:0;height:var(--tt-sat)'; document.body.appendChild(d); const h = d.getBoundingClientRect().height; d.remove(); return h; })() }; });
      check(T('apple-mobile-web-app-status-bar-style=black-translucent is present (the only mode where a background can run under the status bar) and viewport-fit=cover'), mt.meta === 'black-translucent' && mt.vf, mt);
      check(T(`--tt-sat is the real inset (${mt.satPx}px = ${vp.top}px), --tt-sat-fb is not set and no fallback class`), Math.abs(mt.satPx - vp.top) < 0.5 && !mt.fb && !mt.fbClass, mt);
    }
    // ---------- v26.2.1 overlap check (lib262.overlapScan): no visible interactive element overlaps another, no element's centre is covered, at top / middle / bottom of the scroll;
    // and at the end of the scroll the lowest content clears the tray by >= 8px (= --v262-dock-h + safe area are really reserved) ----------
    const ovScan = async (label, opt) => {
      opt = opt || {}; const max = await P.evaluate(() => Math.max(0, document.documentElement.scrollHeight - innerHeight)); const ys = [0, ...(max > 40 ? [Math.round(max / 2)] : []), max]; const bad = []; let clear = null;
      for (const y of ys) {
        await P.evaluate((y) => window.scrollTo(0, y), y); await L.sleep(130);
        const r = await P.evaluate(L.overlapScan, { atBottom: y >= max - 1, scope: opt.scope || null }); bad.push(...[...r.pairs, ...r.covered].map((x) => `y${y}: ${x}`));
        if (y >= max - 1 && !opt.scope) clear = await P.evaluate(() => { const tray = document.querySelector('#v262-ctl .v262-ctl-in'); return { trayTop: tray ? Math.round(tray.getBoundingClientRect().top * 10) / 10 : innerHeight }; }).then((t) => ({ low: r.low, who: r.lowWho, trayTop: t.trayTop, gap: Math.round((t.trayTop - r.low) * 10) / 10 }));
      }
      await P.evaluate(() => window.scrollTo(0, 0));
      await blurCheck(label, opt.scope || null);
      check(T(`${label}: no element overlaps another (interactive rects + centre hit test; top/middle/bottom of the scroll)`), !bad.length, bad.slice(0, 5));
      if (clear) check(T(`${label}: lowest content clears the tray by >= 8px at the end of the scroll (gap ${clear.gap}px)`), clear.gap >= 8 - 0.5, clear);
    };
    // ---------- every game ----------
    const sig = {}; let flip7Shot = false;
    const undoSig = {}; const UNDO = {}; /* v28 UI-007 B: the dock slot #v262-undo is the only Undo on every game */ const OLD_UNDO = ['gen-undo', 'f7-undo', 'cc-undo', 'btn-undo', 'nz-undo', 'rk-undo', 'sw-btn-undo', 'ht-btn-undo', 'oh-btn-undo', 'qw-btn-undo', 'sp-btn-undo', 'sp-btn-undo-top']; const UNDO_D = 'M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8|M3 3v5h5';
    for (const g of GAMES) {
      await P.evaluate((g) => { window.showView('new'); window.quickStart(g); }, g); await L.sleep(450);
      await probeTop('setup-' + g);
      await P.evaluate(() => { for (const n of ['Audrey', 'Zach', 'Sam']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(800);
      const st = await P.evaluate(() => ({ v: document.querySelector('#app-shell .view.active').id, t: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.type }));
      check(T(`${g}: score screen open`), st.v === 'view-active' && st.t === g, st);
      const info = await P.evaluate((LEG) => {
        const q = (id) => document.getElementById(id); const r = (e) => { const b = e.getBoundingClientRect(); return [Math.round(b.left * 10) / 10, Math.round(b.top * 10) / 10, Math.round(b.width * 10) / 10, Math.round(b.height * 10) / 10]; };
        const bar = q('v262-ctl'); const vis = (e) => { const cs = getComputedStyle(e), b = e.getBoundingClientRect(); return cs.display !== 'none' && b.width > 0 && b.height > 0; };
        const btns = ['v262-leave', 'v262-log', 'v262-delete'].map((id) => q(id));
        const sty = (e) => { const c = getComputedStyle(e); return [c.fontSize, c.fontWeight, c.borderRadius, c.height, c.fontFamily.slice(0, 20)].join('|'); };
        return { barVis: vis(bar), barRect: r(bar), rects: btns.map(r), sty: btns.map(sty), txt: btns.map((e) => e.textContent.trim()), legacyVisible: LEG.filter((id) => q(id) && vis(q(id))),
          allVis: btns.every(vis), theme: document.body.className, barBg: getComputedStyle(bar.querySelector('.v262-ctl-in')).backgroundColor, W: innerWidth, sw: document.documentElement.scrollWidth, sticky: getComputedStyle(bar).position,
          leaveTopGap: btns[0].getBoundingClientRect().top, hit: btns.map((e) => { const b = e.getBoundingClientRect(); const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); return !!t && (t === e || e.contains(t)); }) };
      }, LEGACY);
      check(T(`${g}: control bar visible with Leave / Log / Delete`), info.barVis && info.allVis && info.txt.join(',') === 'Leave,Log,Delete', info);
      check(T(`${g}: all three buttons are tappable (nothing covers them)`), info.hit.every(Boolean), info);
      check(T(`${g}: old per-game leave/finish/end buttons are gone from view`), info.legacyVisible.length === 0, info.legacyVisible);
      await ovScan(g);
      UNDO[g] = '#v262-undo';
      const oldU = await P.evaluate((ids) => ids.filter((id) => document.getElementById(id)), OLD_UNDO);
      check(T(`${g}: none of the 12 old per-game Undo buttons is in the DOM`), oldU.length === 0, oldU);
      // Custom (other): the dock Undo is disabled until there is something to undo; after round 1 it is enabled and reverts it (TallyDockUndo 'other').
      if (g === 'other') {
        const hook = await P.evaluate(() => !!(window.TallyDockUndo && window.TallyDockUndo.canUndo));
        await P.locator('.player-row').first().click(); await L.sleep(250); await P.fill('#simple-pts', '5'); await P.click('#commit-simple'); await L.sleep(350);
        const gu = await P.evaluate(() => { const e = document.getElementById('v262-undo'); return { dis: e.disabled, score: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }; });
        if (hook) {
          check(T('other: dock Undo is enabled after round 1'), !gu.dis, gu);
          await ovScan('other after round 1');
          await P.click('#v262-undo'); await L.sleep(300);
          const gh = await P.evaluate(() => ({ dis: document.getElementById('v262-undo').disabled, score: window.ScoreTracker.getState().currentGame.players.map((p) => p.score) }));
          check(T('other: dock Undo reverts round 1 and is disabled again'), gh.dis && gh.score.every((x) => x === 0), gh);
        } else check(T('other: without TallyDockUndo the dock Undo stays disabled (no dead button)'), gu.dis, gu);
      }
      if (UNDO[g]) {
        const u = await P.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return null; const cs = getComputedStyle(e), b = e.getBoundingClientRect(); const sv = e.querySelector('svg'); const sb = sv && sv.getBoundingClientRect();
          const d = sv ? [...sv.querySelectorAll('path')].map((p) => p.getAttribute('d')).join('|') || ((sv.querySelector('use') && document.querySelector(sv.querySelector('use').getAttribute('href')) ? [...document.querySelector(sv.querySelector('use').getAttribute('href')).querySelectorAll('path')].map((p) => p.getAttribute('d')).join('|') : '')) : '';
          const t = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
          return { sel, text: e.textContent.trim(), h: Math.round(b.height * 10) / 10, w: Math.round(b.width * 10) / 10, top: Math.round(b.top * 10) / 10, left: Math.round(b.left * 10) / 10, fs: cs.fontSize, fw: cs.fontWeight, ff: cs.fontFamily.slice(0, 20), rad: cs.borderRadius, tt: cs.textTransform, icon: sb ? Math.round(sb.width) + 'x' + Math.round(sb.height) : null, d, hit: !!t && (t === e || e.contains(t)), vis: cs.display !== 'none' && b.width > 0 }; }, UNDO[g]);
        check(T(`${g}: Undo is a labeled pill ('Undo' text + rotate-ccw icon), >= 44px tall and wide, tappable`), u && u.vis && u.text === 'Undo' && u.h >= 44 && u.w >= 44 && u.d === UNDO_D && u.hit, u);
        check(T(`${g}: Undo pill clears the status bar inset (${u && u.top} >= ${vp.top} + 8)`), u && u.top >= vp.top + 8 - 0.5, u);
        undoSig[g] = u;
      }
      const geo = await P.evaluate(([sat, sab]) => {
        const H = document.documentElement.clientHeight, dock = document.getElementById('v262-ctl').getBoundingClientRect(), nav = document.querySelector('.bottom-nav').getBoundingClientRect();
        const btns = ['v262-leave', 'v262-log', 'v262-delete'].map((id) => document.getElementById(id).getBoundingClientRect());
        const inDock = (e) => e.closest('#v262-ctl, .bottom-nav, #v262-del-modal, #v21-end-game-modal');
        const visible = (e) => { const cs = getComputedStyle(e), r = e.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05 && cs.pointerEvents !== 'none' && r.width > 3 && r.height > 3; };
        const sel = '#view-active button, #view-active a, #view-active input, #view-active select, #view-active textarea, #view-active [onclick], #view-active h1, #view-active h2, #view-active h3, #view-active p, #view-active span, #view-active label, #view-active div';
        const leafy = (e) => /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(e.tagName) || e.hasAttribute('onclick') || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        let minTop = 9999; const offenders = [], pinned = [];
        for (const e of document.querySelectorAll(sel)) {
          if (inDock(e) || !visible(e) || !leafy(e)) continue;
          const r = e.getBoundingClientRect();
          if (r.bottom > 0 && r.top < H) minTop = Math.min(minTop, r.top);
          const cs = getComputedStyle(e);
          let isPinned = cs.position === 'fixed'; if (cs.position === 'sticky') { const t0 = r.top; e.style.position = 'static'; const t1 = e.getBoundingClientRect().top; e.style.position = ''; isPinned = Math.abs(t0 - t1) > 1; }
          if (isPinned && r.bottom > dock.top + 1 && r.top < dock.bottom - 1) pinned.push(e.tagName + '#' + e.id + '.' + (e.className + '').slice(0, 24));
        }
        return { H, dockTop: dock.top, dockBottom: dock.bottom, navTop: nav.top, minTop, btnH: btns.map((r) => r.height), btnTop: btns.map((r) => Math.round(r.top * 10) / 10), pinned: pinned.slice(0, 5), sab };
      }, [vp.top, vp.bottom]);
      check(T(`${g}: dock sits flush above the bottom nav (dock bottom ${Math.round(geo.dockBottom)} <= nav top ${Math.round(geo.navTop)}) and above the ${vp.bottom}px home-indicator inset`), geo.dockBottom <= geo.navTop + 1 && geo.dockBottom <= geo.H - vp.bottom + 1, geo);
      check(T(`${g}: dock buttons are >= 44px tall (${geo.btnH.join('/')})`), geo.btnH.every((h) => h >= 44), geo);
      check(T(`${g}: topmost content clears the status bar by >= 8px (${Math.round(geo.minTop)}px vs inset ${vp.top})`), geo.minTop >= vp.top + 8 - 0.5, geo);
      check(T(`${g}: no pinned (fixed/sticky) game control sits under the dock at scroll 0`), geo.pinned.length === 0, geo);
      check(T(`${g}: no sideways scroll`), info.sw <= info.W, info);
      // v26.2 dock, option C (themed tray): one geometry in every game, 2px frame, radius set 16/12, 15px/600 system type, 1.75px icons, AA labels
      const tray = await P.evaluate((sab) => {
        const H = document.documentElement.clientHeight, W = document.documentElement.clientWidth, inn = document.querySelector('#v262-ctl .v262-ctl-in'), cs = getComputedStyle(inn), b = inn.getBoundingClientRect();
        const btns = [...inn.querySelectorAll('.v262-btn')], bs = btns.map((e) => e.getBoundingClientRect()), bc = btns.map((e) => getComputedStyle(e));
        const lum = (c) => { const m = (c.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map(Number).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }); return 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2]; };
        const solid = (c) => { const m = c.match(/[\d.]+/g) || []; return m.length < 4 || parseFloat(m[3]) > 0.9; };
        const cr = btns.map((e, i) => { const fg = getComputedStyle(e.querySelector('.v262-lbl')).color; const bg = solid(bc[i].backgroundColor) ? bc[i].backgroundColor : cs.backgroundColor; const a = lum(fg), c = lum(bg); return Math.round(((Math.max(a, c) + 0.05) / (Math.min(a, c) + 0.05)) * 100) / 100; });
        const stroke = [...inn.querySelectorAll('.v262-ico, .v262-ico *')].map((e) => getComputedStyle(e).strokeWidth);
        const dockH = getComputedStyle(document.documentElement).getPropertyValue('--v262-dock-h').trim();
        return { W, H, l: b.left, w: b.width, h: b.height, bottom: b.bottom, expBottom: H - (64 + sab + 6), expW: Math.min(W - 24, 400), /* v28 Nav B: 64px shared nav; UI-007 B: 4-slot tray */ labels: btns.map((e) => (e.querySelector('.v262-lbl') || e).textContent.trim()), bw: cs.borderTopWidth, rad: cs.borderTopLeftRadius,
          brad: bc.map((c) => c.borderTopLeftRadius), fs: bc.map((c) => c.fontSize + '/' + c.fontWeight), ff: bc.map((c) => c.fontFamily.slice(0, 14)), bw3: bs.map((r) => Math.round(r.width * 10) / 10), bh: bs.map((r) => r.height),
          cr, stroke: [...new Set(stroke)], dockH, pad: parseFloat(getComputedStyle(document.body).paddingBottom), expPad: 78 + 64 + sab - 8, filt: [inn, ...btns].every((e) => { const c = getComputedStyle(e); return (c.backdropFilter || 'none') === 'none' && c.filter === 'none'; }), surfSolid: solid(cs.backgroundColor) };
      }, vp.bottom);
      check(T(`${g}: dock tray ${Math.round(tray.w)}x${Math.round(tray.h)} = min(viewport - 24, 400) x 56, centered, bottom edge ${Math.round(tray.bottom)} = 6px above the shared 64px nav`), Math.abs(tray.w - tray.expW) < 0.6 && Math.abs(tray.h - 56) < 0.6 && Math.abs(tray.l - (tray.W - tray.w) / 2) < 0.6 && Math.abs(tray.bottom - tray.expBottom) < 0.6, tray);
      check(T(`${g}: tray uses the one radius set and frame (16px tray, 12px segments, 2px frame)`), tray.rad === '16px' && tray.bw === '2px' && tray.brad.every((r) => r === '12px'), tray);
      check(T(`${g}: dock labels are the shared 15px/600 system type (no per-game face or size)`), tray.fs.every((f) => f === '15px/600') && new Set(tray.ff).size === 1 && /apple-system/.test(tray.ff[0]), tray);
      check(T(`${g}: four segments Undo | Leave | Log | Delete, each >= 44px, Log the widest (${tray.bw3.join('/')} x ${tray.bh.join('/')})`), JSON.stringify(tray.labels) === JSON.stringify(['Undo', 'Leave', 'Log', 'Delete']) && tray.bw3[2] >= Math.max(tray.bw3[0], tray.bw3[1], tray.bw3[3]) - 0.6 && tray.bw3.every((x) => x >= 44) && tray.bh.every((x) => x >= 44), tray);
      check(T(`${g}: dock icons are 1.75px stroke`), tray.stroke.length > 0 && tray.stroke.every((x) => x === '1.75px'), tray.stroke);
      check(T(`${g}: dock labels meet AA contrast (${tray.cr.join('/')})`), tray.cr.every((x) => x >= 4.5), tray);
      check(T(`${g}: no blur/filter on the dock, tray surface opaque`), tray.filt && tray.surfSolid, tray);
      check(T(`${g}: --v262-dock-h is the tray's real reserve (78px) and page bottom padding = ${tray.expPad}px`), tray.dockH === '78px' && Math.abs(tray.pad - tray.expPad) < 0.6, tray);
      // v26.2: no blur behind anything pinned. Every element (and ::before/::after) whose computed position is sticky or fixed, visible or not,
      // at the top and at the bottom of the scroll: backdrop-filter and -webkit-backdrop-filter must be none and filter must not blur.
      const blurScan = async () => P.evaluate(() => {
        const bad = []; const d = (e, ps) => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '') + (ps || '')).slice(0, 80);
        let n = 0;
        for (const e of document.querySelectorAll('*')) {
          for (const ps of [null, '::before', '::after']) {
            const c = getComputedStyle(e, ps); if (c.position !== 'sticky' && c.position !== 'fixed') continue; if (ps && (c.content === 'none' || c.content === 'normal')) continue;
            n++; const bf = c.backdropFilter || 'none', wbf = c.webkitBackdropFilter || 'none', f = c.filter || 'none';
            if (bf !== 'none' || wbf !== 'none' || /blur\(/.test(f)) bad.push(d(e, ps) + ' bf=' + bf + ' wbf=' + wbf + ' f=' + f);
          }
        }
        return { n, bad };
      });
      const bz0 = await blurScan(); await P.evaluate(() => window.scrollTo(0, 999999)); await L.sleep(200); const bz1 = await blurScan(); await P.evaluate(() => window.scrollTo(0, 0)); await L.sleep(120);
      check(T(`${g}: no sticky/fixed element has a backdrop-filter or blur filter (${bz0.n} pinned elements checked, top and bottom of scroll)`), bz0.bad.length === 0 && bz1.bad.length === 0, { top: bz0.bad.slice(0, 6), bottom: bz1.bad.slice(0, 6) });
      sig[g] = info;
      await probeTop('score-' + g); await probeLayout('score-' + g);
      await shot('score_' + g);
      if (g === 'flip7') await P.screenshot({ path: `${OUT}/${vp.n}_FLIP7_controls.png` });
      if (g === 'flip7') {
        const f7 = await P.evaluate(() => ({ gear: !!document.getElementById('f7-options'), top: [...document.querySelectorAll('#flip7-board .f7-top button')].map((e) => e.id) }));
        check(T('flip7: gear button (#f7-options) is gone; top bar = 200 PTS | + (Undo lives in the dock)'), !f7.gear && f7.top.join() === 'f7-target,f7-add-player', f7);
        await P.click('#f7-target'); await L.sleep(250);
        const sh = await P.evaluate(() => { const s = document.getElementById('f7-sheet'); return { open: !s.hidden, tgt: s.querySelectorAll('.f7-tgt').length, fin: !!document.getElementById('f7-opt-finish'), btns: [...s.querySelectorAll('.f7-sbtn')].map((b) => b.textContent.trim()) }; });
        check(T('flip7: the 200 PTS pill opens the target picker; no duplicate Finish & Save in that sheet'), sh.open && sh.tgt === 3 && !sh.fin && !sh.btns.some((t) => /Finish/i.test(t)), sh);
        check(T('flip7: the target sheet has no Discard Game (dock Delete covers it); targets, Reset Scores and Close remain'), sh.open && sh.tgt === 3 && !sh.btns.some((t) => /Discard/i.test(t)) && sh.btns.some((t) => /Reset Scores/.test(t)) && sh.btns.some((t) => /^Close$/.test(t)), sh);
        const noDisc = await P.evaluate(() => !document.getElementById('f7-opt-discard') && typeof window.discardGame === 'function');
        check(T('flip7: #f7-opt-discard is not in the DOM and discardGame() still exists'), noDisc, noDisc);
        await P.evaluate(() => window.f7CloseSheet()); await L.sleep(150);
      }
      // sticky: scroll and make sure the bar holds the top
      const r0 = info.barRect;
      const stick = await P.evaluate(async () => { window.scrollTo(0, 999999); await new Promise((r) => setTimeout(r, 250)); const dock = document.getElementById('v262-ctl').getBoundingClientRect(), H = document.documentElement.clientHeight; const sy = scrollY;
        const inDock = (e) => e.closest('#v262-ctl, .bottom-nav, #v262-del-modal, #v21-end-game-modal');
        const visible = (e) => { const cs = getComputedStyle(e), r = e.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05 && cs.pointerEvents !== 'none' && r.width > 3 && r.height > 3; };
        const leafy = (e) => /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(e.tagName) || e.hasAttribute('onclick') || [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        const nav = document.querySelector('.bottom-nav').getBoundingClientRect(); const hid = [];
        for (const e of document.querySelectorAll('#view-active button, #view-active a, #view-active input, #view-active select, #view-active textarea, #view-active [onclick], #view-active h1, #view-active h2, #view-active h3, #view-active p, #view-active span, #view-active label, #view-active div')) {
          if (inDock(e) || !visible(e) || !leafy(e)) continue; const r = e.getBoundingClientRect(); if (r.height > 400) continue;
          if (r.bottom > dock.top + 1 && r.top < H && r.top < nav.bottom) hid.push(e.tagName + '#' + e.id + '.' + (e.className + '').slice(0, 24) + '@' + Math.round(r.top) + '-' + Math.round(r.bottom));
        }
        window.scrollTo(0, 0); return { top: dock.top, bottom: dock.bottom, sy, hid: hid.slice(0, 6), dockTop: dock.top }; });
      check(T(`${g}: dock does not move while scrolling (fixed; top ${Math.round(stick.top)} vs ${Math.round(r0[1])})`), Math.abs(stick.top - r0[1]) < 1.5, { stick, r0 });
      check(T(`${g}: scrolled to the very bottom nothing is hidden behind the dock or nav`), stick.hid.length === 0, stick);
      if (FULLFLOW(vp.n)) {
        // Leave keeps the game in progress
        await P.click('#v262-leave'); await L.sleep(500);
        const lv = await P.evaluate(() => ({ v: document.querySelector('#app-shell .view.active').id, sessions: window.ScoreTracker.listOpenGames ? window.ScoreTracker.listOpenGames().length : -1, bar: !document.getElementById('v262-ctl').hidden, inprog: (() => { const s = document.getElementById('v21-active-games-section'); return !!s && !s.hidden && s.getBoundingClientRect().height > 0; })() }));
        check(T(`${g}: Leave goes to Play, bar hides, game kept In Progress`), lv.v === 'view-new' && !lv.bar && (lv.sessions > 0 || lv.inprog), lv);
        await P.evaluate(() => window.showView('active')); await L.sleep(500);
        const back = await P.evaluate(() => ({ v: document.querySelector('#app-shell .view.active').id, t: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.type, bar: !document.getElementById('v262-ctl').hidden }));
        // Tracker tab may show empty state if leave parked the session: resume through the In Progress card when needed
        if (!back.t) { await P.evaluate(() => { window.showView('new'); }); await L.sleep(400); await P.evaluate(() => { const b = document.querySelector('#v21-active-games-list button, #v21-active-games-list [data-v21-resume], #v21-active-games-list .v21-active-card'); if (b) b.click(); }); await L.sleep(600); }
        const back2 = await P.evaluate(() => ({ t: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.type, bar: !document.getElementById('v262-ctl').hidden, v: document.querySelector('#app-shell .view.active').id }));
        check(T(`${g}: game resumes after Leave with bar back`), back2.t === g && back2.bar && back2.v === 'view-active', { back, back2 });
        // Delete asks first
        await P.click('#v262-delete'); await L.sleep(250);
        const d1 = await P.evaluate(() => { const m = document.getElementById('v262-del-modal'); const r = m.querySelector('.v262-del-card').getBoundingClientRect(); return { open: !m.hidden, title: document.getElementById('v262-del-title').textContent, game: !!window.ScoreTracker.getState().currentGame, cardBottomOk: r.bottom <= innerHeight, hist: window.ScoreTracker.getState().history.length }; });
        check(T(`${g}: Delete opens a confirm first, game still there`), d1.open && d1.game && /Delete/.test(d1.title) && d1.cardBottomOk, d1);
        if (g === 'flip7' || g === 'nertz') await shot('delete_confirm_' + g);
        await P.click('#v262-del-cancel'); await L.sleep(200);
        const d2 = await P.evaluate(() => ({ open: !document.getElementById('v262-del-modal').hidden, game: !!window.ScoreTracker.getState().currentGame }));
        check(T(`${g}: Keep game closes the confirm and keeps the game`), !d2.open && d2.game, d2);
        // Log (opens the universal End sheet), then Keep Playing, then Save -> History +1
        await P.click('#v262-log'); await L.sleep(300);
        const l1 = await P.evaluate(() => ({ open: !document.getElementById('v21-end-game-modal').hidden, title: document.getElementById('v21-end-game-title').textContent }));
        check(T(`${g}: Log opens the End Game sheet`), l1.open, l1);
        await P.click('#btn-v21-end-cancel'); await L.sleep(200);
        const h0 = await P.evaluate(() => window.ScoreTracker.getState().history.length);
        await P.click('#v262-log'); await L.sleep(250); await P.click('#btn-v21-end-save'); await L.sleep(900);
        const l2 = await P.evaluate(() => ({ h: window.ScoreTracker.getState().history.length, v: document.querySelector('#app-shell .view.active').id, game: !!window.ScoreTracker.getState().currentGame, bar: !document.getElementById('v262-ctl').hidden }));
        check(T(`${g}: Log > Save writes one History record and lands on History`), l2.h === h0 + 1 && l2.v === 'view-history' && !l2.game && !l2.bar, { h0, l2 });
        if (g === 'nertz' && vp.n === 'phone402') {
          await P.evaluate(() => window.showView('history')); await L.sleep(700);
          const row = await P.$('#history-list .v27-hl-card, #history-list .history-item'); if (row) { await row.click(); await L.sleep(900); await shot('HISTORY_detail'); await probeTop('history-detail', '#v26-hist-sheet'); }
          await P.evaluate(() => { const c = document.querySelector('[data-act="close"]'); if (c) c.click(); }); await L.sleep(400);
        }
        // fresh game again, then Delete for real
        await P.evaluate((g) => { window.showView('new'); window.quickStart(g); }, g); await L.sleep(450);
        await P.evaluate(() => { for (const n of ['Audrey', 'Zach']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(800);
        const h1 = await P.evaluate(() => window.ScoreTracker.getState().history.length);
        await P.click('#v262-delete'); await L.sleep(250); await P.click('#v262-del-confirm'); await L.sleep(700);
        const d3 = await P.evaluate(() => ({ h: window.ScoreTracker.getState().history.length, game: !!window.ScoreTracker.getState().currentGame, v: document.querySelector('#app-shell .view.active').id, bar: !document.getElementById('v262-ctl').hidden, sess: window.ScoreTracker.listOpenGames ? window.ScoreTracker.listOpenGames().length : -1 }));
        check(T(`${g}: Delete > confirm discards, History unchanged, back on Play`), d3.h === h1 && !d3.game && d3.v === 'view-new' && !d3.bar && d3.sess === 0, { h1, d3 });
      } else {
        await P.evaluate(() => { try { window.discardGame(); } catch (_) {} }); await L.sleep(350);
      }
    }
    // ---------- Qwirkle: every state and sheet (v26.2.1: the sticky Add Turn / Pass-Swap slab sat under the tray and over the bonus buttons) ----------
    {
      const QT = [{ p: 0, pts: 6 }, { p: 1, pts: 4 }, { p: 2, pts: 8 }, { p: 3, pts: 3 }, { p: 0, pts: 9 }, { p: 1, pts: 12, q: 1 }, { p: 2, pts: 5 }, { p: 3, pts: 7 }, { p: 0, pts: 2 }, { p: 1, pts: 6 }, { p: 2, pts: 0 }, { p: 3, pts: 10 }];
      await P.evaluate(() => { window.showView('new'); window.quickStart('qwirkle'); }); await L.sleep(450);
      await P.evaluate(() => { for (const n of ['Audrey', 'Zach', 'Sam']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(800);
      await P.evaluate((T) => { const U = window.QwirkleUI; for (const t of T) { U.selectPlayer(t.p); if (t.pts) U.addPoints(t.pts); if (t.q) U.toggleQwirkle(); U.addTurn(); } }, QT); await L.sleep(300);
      await ovScan('qwirkle mid-game (12 turns, nothing drafted: Pass / Swap)');
      const cta0 = await P.evaluate(() => { const b = document.getElementById('qw-btn-add'), c = getComputedStyle(b), r = b.getBoundingClientRect(); return { txt: b.textContent.trim(), mode: b.dataset.mode, pos: getComputedStyle(b.parentElement).position, w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, rad: c.borderRadius, bg: c.backgroundColor }; });
      check(T('qwirkle: Pass / Swap is in normal flow (not sticky, full-width navy pill from 1539ae3, >= 44px tall)'), /Pass/.test(cta0.txt) && cta0.pos === 'static' && cta0.h >= 44, cta0);
      await P.evaluate(() => { const U = window.QwirkleUI; U.addPoints(7); U.addPoints(12); U.toggleQwirkle(); U.toggleWentOut(); }); await L.sleep(200);
      const cta1 = await P.evaluate(() => { const b = document.getElementById('qw-btn-add'); return { txt: b.textContent.trim(), mode: b.dataset.mode, h: Math.round(b.getBoundingClientRect().height) }; });
      check(T('qwirkle: with points drafted the same button reads Add Turn'), cta1.txt === 'Add Turn' && cta1.h >= 44, cta1);
      await ovScan('qwirkle draft (19 pts + Qwirkle + Went Out: Add Turn)');
      await P.evaluate(() => { window.QwirkleUI.clearTurn(); document.getElementById('qw-custom-add').click(); }); await L.sleep(200);
      await ovScan('qwirkle validation message shown');
      await P.evaluate(() => { window.QwirkleUI.clearTurn(); document.getElementById('qw-history-drawer').open = true; }); await L.sleep(250);
      await ovScan('qwirkle Turn History open (12 rows)');
      await P.evaluate(() => { document.getElementById('qw-history-drawer').open = false; window.scrollTo(0, 0); }); await L.sleep(150);
      await P.click('#v262-delete'); await L.sleep(400);
      const dm = await P.evaluate(() => { const m = document.getElementById('v262-del-modal'); return !!m && !m.hidden && m.checkVisibility(); });
      check(T('qwirkle: Delete sheet opens'), dm, dm); await ovScan('qwirkle Delete sheet', { scope: '#v262-del-modal' });
      await P.evaluate(() => window.TallyItV262.closeDelete()); await L.sleep(250);
      await P.evaluate(() => { const U = window.QwirkleUI; U.selectPlayer(0); U.addPoints(5); U.toggleWentOut(); U.addTurn(); }); await L.sleep(600);
      const em = await P.evaluate(() => { const m = document.getElementById('v21-end-game-modal'); return !!m && m.checkVisibility() && m.getBoundingClientRect().width > 100; });
      check(T('qwirkle: game over opens the End game sheet'), em, em); await ovScan('qwirkle End game sheet', { scope: '#v21-end-game-modal' });
      await P.keyboard.press('Escape'); await P.evaluate(() => { const m = document.getElementById('v21-end-game-modal'); if (m && !m.hidden) { const c = m.querySelector('button'); } }); await L.sleep(200);
      await ovScan('qwirkle game over screen');
      await P.evaluate(() => { try { window.discardGame(); } catch (_) {} }); await L.sleep(350);
    }
    // identical bar across games (same position/size/typography; only colors differ)
    const ref = sig['flip7'];
    const same = GAMES.every((g) => JSON.stringify(sig[g].rects) === JSON.stringify(ref.rects) && JSON.stringify(sig[g].sty) === JSON.stringify(ref.sty) && JSON.stringify(sig[g].barRect.slice(0, 3)) === JSON.stringify(ref.barRect.slice(0, 3)));
    check(T('dock identical in all 11 games: same top edge, width, button rects, size/type/radius'), same, GAMES.map((g) => [g, sig[g].rects.join(';'), sig[g].barRect.join(',')]));
    const uk = Object.keys(undoSig); const u0 = undoSig[uk[0]];
    check(T(`dock Undo identical across ${uk.join('/')}: same height, font size/weight/family, radius, icon size`), uk.length === GAMES.length && uk.every((g) => ['h', 'fs', 'fw', 'ff', 'rad', 'tt', 'icon'].every((k) => undoSig[g][k] === u0[k])), uk.map((g) => [g, undoSig[g].h, undoSig[g].w, undoSig[g].fs, undoSig[g].fw, undoSig[g].ff, undoSig[g].rad, undoSig[g].icon]));
    const colors = new Set(GAMES.map((g) => sig[g].barBg));
    check(T(`dock tray keeps each game's own surface colour (${colors.size} distinct tray backgrounds)`), colors.size >= 9, [...colors]);
    // Play with a game started then left: still safe
    await P.evaluate(() => window.showView('new')); await L.sleep(400); await probeTop('play-after');
    check(T('zero console/page errors'), errs.length === 0, errs);
    await ctx.close();
  }
  L.fs.writeFileSync(`${OUT}/results.txt`, results.join('\n'));
  console.log(results.filter((r) => r.startsWith('FAIL')).join('\n')); console.log(failed ? `\n${failed} FAILED (${results.length} checks)` : `\nALL PASSED (${results.length} checks)`);
  await b.close(); server.close(); process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(results.filter((r) => r.startsWith('FAIL')).join('\n')); console.error(e); process.exit(2); });
