// shared harness for v26.2: server + mock supabase + CDP safe-area emulation
const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path'), http = require('http');
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8');
function serve(ROOT, PORT) {
  return http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split('?')[0]); const f = path.join(ROOT, p);
    if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('nf'); }
    const t = f.endsWith('.html') ? 'text/html' : f.endsWith('.js') ? 'application/javascript' : f.endsWith('.json') ? 'application/json' : f.endsWith('.png') ? 'image/png' : f.endsWith('.svg') ? 'image/svg+xml' : f.endsWith('.css') ? 'text/css' : 'image/jpeg';
    res.writeHead(200, { 'Content-Type': t }); res.end(fs.readFileSync(f));
  }).listen(PORT);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// vp: {n,w,h,s,m,top,bottom}
async function open(b, vp, port, opts = {}) {
  const ctx = await b.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: vp.s, isMobile: vp.m, hasTouch: vp.m });
  await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
  const P = await ctx.newPage(); const errs = [];
  P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  P.on('dialog', (d) => d.accept());
  const cdp = await ctx.newCDPSession(P);
  const inset = async () => { await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { top: vp.top || 0, bottom: vp.bottom || 0, left: 0, right: 0 } }); };
  await inset();
  await P.goto(`http://localhost:${port}/game_tracker.html`, { waitUntil: 'networkidle' });
  await inset();
  await P.evaluate(() => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: 'user-dev-1', email: 'rand@example.com' } })); await sleep(1200);
  return { ctx, P, errs, cdp };
}

// ---- v26.2 overlap check (browser-side; pass to page.evaluate) ----
// Interactive elements = buttons, inputs, selects, textareas, links, [role=button|option|tab], summary, focusable [tabindex], plus the dock tray.
// FAIL 1: bounding rects of two visible interactive elements intersect (> 1.5px both ways; an element and its own descendant are not a pair).
// FAIL 2: the centre of a visible interactive element (or of a visible text/icon element) is covered: document.elementFromPoint() returns something
//         that is neither the element, nor inside it (nor, for text, an ancestor of it nor a <label> for it).
// Pinned = position fixed or sticky (itself or an ancestor). Normal content scrolling under a pinned bar is not an overlap while the page can still
// scroll (pass atBottom=false); at the end of the scroll (atBottom=true) nothing may sit under a pinned element, and two pinned elements may never overlap.
function overlapScan(opts) {
  const atBottom = typeof opts === 'object' ? !!opts.atBottom : !!opts; const sy = scrollY; const smax = Math.max(0, document.documentElement.scrollHeight - innerHeight); const scope = typeof opts === 'object' ? opts.scope || null : null; // scope = an open sheet: only its own controls and text are tested (the page behind a scrim is inert)
  const desc = (e) => (e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '')).slice(0, 56);
  const vw = innerWidth, vh = innerHeight;
  // visible rect = bounding rect clipped by the viewport and by every scroll/overflow container above it (an inner list's rows scrolled out of view are not on screen)
  const vrect = (e) => { const r = e.getBoundingClientRect(); let l = Math.max(0, r.left), t = Math.max(0, r.top), rr = Math.min(vw, r.right), b = Math.min(vh, r.bottom);
    for (let n = e.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) { const c = getComputedStyle(n); if (c.overflowX === 'visible' && c.overflowY === 'visible') continue; const q = n.getBoundingClientRect(); l = Math.max(l, q.left); t = Math.max(t, q.top); rr = Math.min(rr, q.right); b = Math.min(b, q.bottom); }
    return { l, t, r: rr, b }; };
  const vis = (e) => { if (!e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false; const q = e.getBoundingClientRect(); if (q.width < 1 || q.height < 1) return false; const v = vrect(e); return v.r - v.l >= 1 && v.b - v.t >= 1; };
  const pinned = (e) => { for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const p = getComputedStyle(n).position; if (p === 'fixed' || p === 'sticky') return true; } return false; };
  const SEL = 'button,input:not([type=hidden]),select,textarea,a[href],[role=button],[role=option],[role=tab],summary,[tabindex]:not([tabindex="-1"]),#v262-ctl .v262-ctl-in';
  const ctl = [...new Set(document.querySelectorAll(SEL))].filter((e) => (!scope || e.closest(scope)) && vis(e) && getComputedStyle(e).pointerEvents !== 'none' && !e.closest('[inert]'));
  const hidden = (e) => !!e.closest('[aria-hidden="true"]') && !e.matches(SEL);
  const txt = [...document.querySelectorAll('body *')].filter((e) => {
    if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') return false; if (e.closest('[aria-hidden="true"]') || e.closest('.qw-defs') || e.closest('.tt-sr')) return false; /* v28: .tt-sr is visually hidden copy of an icon glyph (1px, clipped) */
    if ((scope && !e.closest(scope)) || ctl.includes(e) || !vis(e)) return false; const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()); return own || e.tagName === 'IMG' || (e.tagName.toLowerCase() === 'svg' && e.getBoundingClientRect().width >= 12);
  });
    const pin = new Map(); const isPin = (e) => { if (!pin.has(e)) pin.set(e, pinned(e)); return pin.get(e); };
  // A pinned bar docked to an edge may cover content that can be scrolled out from under it: a top bar once scrollY > 0, a bottom bar until the end of the scroll.
  // Anything else (two pinned elements, a pinned element over content that cannot move away, a bar over content at the wrong end) is an overlap.
  const tolerated = (pinnedEl, other) => { if (isPin(other)) return false; const r = vrect(pinnedEl); const top = (r.t + r.b) / 2 < vh / 2; return top ? sy > 1 : sy < smax - 1; };
  const out = { pairs: [], covered: [], n: ctl.length, nt: txt.length, low: 0, lowWho: '' };
  for (let i = 0; i < ctl.length; i++) for (let j = i + 1; j < ctl.length; j++) {
    const a = ctl[i], b = ctl[j]; if (a.contains(b) || b.contains(a)) continue;
    const A = vrect(a), B = vrect(b);
    const w = Math.min(A.r, B.r) - Math.max(A.l, B.l), h = Math.min(A.b, B.b) - Math.max(A.t, B.t); if (w <= 1.5 || h <= 1.5) continue;
    const pa = isPin(a), pb = isPin(b); if (pa !== pb && tolerated(pa ? a : b, pa ? b : a)) continue;
    out.pairs.push(desc(a) + ' x ' + desc(b) + ' (' + Math.round(w) + 'x' + Math.round(h) + 'px)');
  }
  const test = (e, tier) => {
    const r = vrect(e); const cx = (r.l + r.r) / 2, cy = (r.t + r.b) / 2; const h = document.elementFromPoint(cx, cy); if (!h) return;
    if (h === e || e.contains(h)) return; if (tier === 'txt' && h.contains(e)) return; if (h.tagName === 'LABEL' && h.control === e) return;
    if (isPin(h) && !isPin(e)) { let pe = h; while (pe && !['fixed', 'sticky'].includes(getComputedStyle(pe).position)) pe = pe.parentElement; if (pe && tolerated(pe, e)) return; } out.covered.push(desc(e) + ' covered by ' + desc(h) + ' at ' + Math.round(cx) + ',' + Math.round(cy));
  };
  ctl.forEach((e) => test(e, 'ctl')); txt.forEach((e) => test(e, 'txt'));
  // lowest on-screen content of the score view (not pinned, clipped by scroll containers): used for the clearance-above-the-tray check
  [...ctl, ...txt].forEach((e) => { if (!e.closest('#view-active') || isPin(e)) return; let b = e.getBoundingClientRect().bottom;
    for (let n = e.parentElement; n && n !== document.body && n !== document.documentElement; n = n.parentElement) { const c = getComputedStyle(n); if (c.overflowX === 'visible' && c.overflowY === 'visible') continue; b = Math.min(b, n.getBoundingClientRect().bottom); }
    if (b > out.low) { out.low = Math.round(b * 10) / 10; out.lowWho = desc(e); } });
  return out;
}
const VPS = [
  { n: 'phone', w: 390, h: 844, s: 3, m: true, top: 59, bottom: 34 },
  { n: 'phone402', w: 402, h: 874, s: 3, m: true, top: 62, bottom: 34 },
  { n: 'phone402i0', w: 402, h: 812, s: 3, m: true, top: 0, bottom: 34 }, // v26.2: default status-bar style (new Home Screen installs): the OS owns the 62px bar, top inset 0
  { n: 'phone440', w: 440, h: 956, s: 3, m: true, top: 62, bottom: 34 },
  { n: 'ipadP', w: 820, h: 1180, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'ipadL', w: 1180, h: 820, s: 2, m: true, top: 24, bottom: 20 },
  { n: 'desk', w: 1440, h: 900, s: 1, m: false, top: 0, bottom: 0 },
];
const BLUR_LINE = 112; // css px from the top of the screen: the iOS 26/27 scroll-edge blur under a black-translucent status bar ends at about 112px
module.exports = { chromium, serve, open, sleep, VPS, fs, path, overlapScan, BLUR_LINE };
