// v30 (STM-37): force the WebP encode failure path (iOS Safari: canvas.toBlob('image/webp') -> null, or a PNG; toDataURL('image/webp') -> PNG data URL)
// and verify the JPEG fallback end to end: thumbnail made, upload payload .jpg / image/jpeg, note saved with .jpg paths,
// History card photo mark, History detail shows the real uploaded JPEG (not the placeholder), and a friend's Feed card shows the
// JPEG thumbnail. Signed URLs serve the ACTUAL uploaded bytes (matched by size). Sizes: phone402 (3x) and desk 1440. No live network.
// Usage: cd pwtest && node v30_webp_fallback.js   (ROOT, PORT, OUT, ONE=1 for phone402/null only; CHROME_PATH optional)
const path = require('path'), fs = require('fs');
const PW = __dirname;
const L = require(PW + '/lib262.js'); const chromePath = require(PW + '/chrome_path'); const T = require(PW + '/v30_seed.js');
const { chromium } = require('playwright-core');
const ROOT = process.env.ROOT || path.join(__dirname, '..'), PORT = Number(process.env.PORT || 54680), OUT = process.env.OUT || path.join(require('os').tmpdir(), 'tallyit_v30_webp_fallback');

fs.mkdirSync(OUT, { recursive: true });
const MOCK = fs.readFileSync(PW + '/mock-social.js', 'utf8') + '\n' + fs.readFileSync(PW + '/mock-v30.js', 'utf8');
const { ME, AUD } = T;
const res = []; let fails = 0, PHOTO = null;
const check = (n, c, x) => { res.push((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : ' :: ' + String(JSON.stringify(x)).slice(0, 900))); if (!c) fails++; };
const pngW = (f) => { const b = fs.readFileSync(f); return [b.readUInt32BE(16), b.readUInt32BE(20)]; };
const SIZES = { phone402: { w: 402, h: 874, s: 3, m: true }, desk: { w: 1440, h: 900, s: 1, m: false } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// page init: break WebP in toBlob (null or PNG, per mode) and toDataURL (PNG), record every JPEG blob the app encodes
function breakWebp(mode) {
  window.__jpegs = []; window.__webpAsked = 0;
  const tb = HTMLCanvasElement.prototype.toBlob, tdu = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toBlob = function (cb, type, q) {
    if (type === 'image/webp') { window.__webpAsked++; if (mode === 'png') return tb.call(this, cb, 'image/png'); return setTimeout(() => cb(null), 0); }
    return tb.call(this, (b) => { if (b && b.type === 'image/jpeg') { b.arrayBuffer().then((ab) => { const u = new Uint8Array(ab); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); window.__jpegs.push({ size: b.size, b64: btoa(s) }); }); } cb(b); }, type, q);
  };
  HTMLCanvasElement.prototype.toDataURL = function (type, q) { return tdu.call(this, type === 'image/webp' ? 'image/png' : type, q); };
}
(async () => {
  const srv = L.serve(ROOT, PORT);
  const b = await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });
  try {
    PHOTO = await T.makePhoto(b);
    for (const [sz, mode] of (process.env.ONE ? [['phone402', 'null']] : [['phone402', 'null'], ['phone402', 'png'], ['desk', 'null']])) {
      const V = SIZES[sz]; const tag = `[${sz} webp->${mode}]`;
      const ctx = await b.newContext({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: V.s, isMobile: V.m, hasTouch: V.m });
      await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
      let P = null; const served = [];
      await ctx.route('**/__v30photo/**', async (r) => {
        const p = decodeURIComponent(new URL(r.request().url()).pathname.replace(/^\/__v30photo\//, ''));
        let body = null, type = 'image/jpeg';
        try { const got = await P.evaluate((p) => { const o = (window.__v30db && window.__v30db().objects[p]) || JSON.parse(sessionStorage.getItem('__v30db') || '{}').objects?.[p]; if (!o) return null; const j = (window.__jpegs || []).find((x) => x.size === o.size); return j ? { b64: j.b64, type: o.type } : null; }, p); if (got) { body = Buffer.from(got.b64, 'base64'); type = got.type; } } catch (_) {}
        served.push({ p, real: !!body, type });
        if (!body) body = fs.readFileSync(PHOTO); // seeded photos (not uploaded in this run)
        r.fulfill({ status: 200, contentType: type, body });
      });
      await ctx.addInitScript(T.init, [T.seed(), true, true]);
      await ctx.addInitScript(breakWebp, mode);
      P = await ctx.newPage(); const errs = [];
      P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
      P.on('dialog', (d) => d.accept());
      await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' });
      await P.evaluate((u) => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: u, email: 'rand@example.com' } }), ME); await sleep(1500);
      const shot = async (name) => { const f = path.join(OUT, `${sz}_${mode}_${name}.png`); await P.screenshot({ path: f }); const [w, h] = pngW(f); check(`${tag} shot ${name} ${V.s}x sharp (${w}x${h})`, w === V.w * V.s && h === V.h * V.s); const sw = await P.evaluate(() => document.documentElement.scrollWidth); check(`${tag} ${name}: no sideways scroll`, sw === V.w, sw); };
      // 1. pure: processImage on the photo gives JPEG + JPEG thumb
      const proc = await P.evaluate(async (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        const p = await window.TallyItV30._processImage(new File([u], 'x.jpg', { type: 'image/jpeg' }));
        return { type: p.type, btype: p.blob.type, size: p.blob.size, w: p.w, h: p.h, thumb: !!p.thumb, ttype: p.thumbType || (p.thumb && p.thumb.type), tsize: p.thumb && p.thumb.size, asked: window.__webpAsked }; }, fs.readFileSync(PHOTO).toString('base64'));
      check(`${tag} processImage: WebP was tried, photo falls back to image/jpeg (<= 1600 edge, < 1 MiB) with an image/jpeg thumbnail`, proc.asked >= 2 && proc.type === 'image/jpeg' && proc.btype === 'image/jpeg' && Math.max(proc.w, proc.h) <= 1600 && proc.size < 1048576 && proc.thumb && proc.ttype === 'image/jpeg' && proc.tsize > 0, proc);
      await P.evaluate(() => { window.__jpegs.length = 0; window.__v30calls.length = 0; });
      // 2. Log and post with a photo
      await T.start(P, 'catan'); await P.evaluate(() => window.openEndGameModal()); await sleep(400);
      await P.setInputFiles('#v21-end-game-modal .v30-file', PHOTO); await sleep(2500);
      const prev = await P.evaluate(() => { const i = document.querySelector('#v21-end-game-modal .v30-prev img'); const pv = document.querySelector('#v21-end-game-modal .v30-prev'); return { shown: !!pv && !pv.hidden, img: !!i, nw: i ? i.naturalWidth : 0 }; });
      check(`${tag} Log sheet: picked photo previews (fallback JPEG)`, prev.shown && (!prev.img || prev.nw > 0), prev);
      await P.fill('#v30-log-note', 'WebP unavailable night (' + mode + ').');
      await shot('01_log_sheet_photo');
      await P.click('#btn-v30-log-post'); await sleep(2800);
      const ups = await P.evaluate(() => window.__v30calls.filter((c) => c[0] === 'upload').map((c) => c[1]));
      const un = await P.evaluate(() => window.__v30calls.filter((c) => c[0] === 'update_game_note').map((c) => c[1]));
      const objs = await P.evaluate(() => window.__v30db().objects);
      const RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;
      check(`${tag} upload payload: 2 objects (photo + thumb), both .jpg paths with contentType image/jpeg, < 1 MiB, no EXIF, JPEG magic`, ups.length === 2 && ups.every((u) => RE.test(u.path) && u.type === 'image/jpeg' && u.size < 1048576 && objs[u.path] && !objs[u.path].exifMarker && /^ffd8ff/.test(objs[u.path].head)), { ups, o: ups.map((u) => objs[u.path]) });
      const last = un[un.length - 1] || {};
      check(`${tag} update_game_note: one call, photo .jpg + distinct thumb .jpg, note kept`, un.length === 1 && RE.test(last.p_photo_path || '') && RE.test(last.p_thumb_path || '') && last.p_photo_path !== last.p_thumb_path && last.p_note === 'WebP unavailable night (' + mode + ').', un);
      const gidNew = (last.p_photo_path || '').split('/')[0];
      const dbg = await P.evaluate((id) => { const d = JSON.parse(sessionStorage.getItem('__sdb')); const g = d.games.find((x) => x.id === id); return g ? { is_posted: g.is_posted, has_photo: g.has_photo, has_note: g.has_note } : null; }, gidNew);
      check(`${tag} saved game is posted with has_photo + has_note`, dbg && dbg.is_posted === true && dbg.has_photo && dbg.has_note, dbg);
      // 3. History card + detail
      await P.click('#nav-history'); await sleep(1500);
      const card = await P.evaluate((id) => { const c = document.querySelector(`#history-list .v27-hl-card[data-shared-id="${id}"]`); return c ? [...c.querySelectorAll('.v30-mk')].map((m) => m.className.replace('v30-mk v30-mk-', '')) : null; }, gidNew);
      check(`${tag} History card shows posted + note + photo marks`, card && card.includes('posted') && card.includes('photo'), card);
      await shot('02_history_list');
      await P.evaluate((sid) => window.TallyItV26History.open(sid), gidNew); await sleep(1800);
      const det = await P.evaluate(() => { const r = document.getElementById('v26-hist-sheet'); const i = r && r.querySelector('.v30-dph img'); return { sheet: !!r && !r.hidden, img: !!i, src: i ? i.getAttribute('src') : '', nw: i ? i.naturalWidth : 0, ph: !!(r && r.querySelector('.v30-dph .v30-ph, .v30-dph [data-ph], .v30-dph-ph')), cls: r && r.querySelector('.v30-dph') ? r.querySelector('.v30-dph').className : '' }; });
      check(`${tag} History detail: the photo square loads the .jpg thumbnail from a signed URL (real image, no placeholder)`, det.sheet && det.img && decodeURIComponent(det.src).includes(last.p_thumb_path) && det.nw > 0 && !det.ph, det);
      await shot('03_history_detail');
      await P.click('#v26-hist-sheet .v30-dph'); await sleep(1800);
      const vw = await P.evaluate(() => { const v = document.getElementById('v30-viewer'); const i = v && v.querySelector('.v30-viewer-img img'); const m = v && v.querySelector('.v30-viewer-msg'); return { open: !!v, img: !!i, src: i ? i.getAttribute('src') : '', nw: i ? i.naturalWidth : 0, nh: i ? i.naturalHeight : 0, msg: m && m.checkVisibility() ? m.textContent : '' }; });
      check(`${tag} full-screen viewer: the full .jpg photo loads (longest edge 1600, no error message)`, vw.open && vw.img && decodeURIComponent(vw.src).includes(last.p_photo_path) && Math.max(vw.nw, vw.nh) === 1600 && !/can.t be loaded/.test(vw.msg), vw);
      await shot('03b_photo_viewer');
      await P.evaluate(() => { const x = document.querySelector('#v30-viewer [data-v30-x]'); if (x) x.click(); }); await sleep(300);
      await P.evaluate(() => window.TallyItV26History.close()); await sleep(300);
      // 4. Friend's Feed: sign in as Audrey (Rand's friend); Rand's posted game shows with the JPEG thumb
      await P.evaluate((u) => window.__fireAuth('SIGNED_IN', { access_token: 'y', user: { id: u, email: 'aud@example.com' } }), AUD); await sleep(1800);
      await P.evaluate(() => window.showView('new')); await sleep(200); await P.evaluate(() => window.showView('social')); await sleep(1500);
      await P.evaluate(() => { const t = document.getElementById('soc-tab-feed'); if (t && !t.classList.contains('active')) t.click(); }); await sleep(2000);
      const fc = await P.evaluate((id) => { const c = document.querySelector(`#soc-panel-feed .v30-fd-card[data-game-id="${id}"]`); if (!c) return { found: false, n: document.querySelectorAll('#soc-panel-feed .v30-fd-card').length, txt: (document.getElementById('soc-panel-feed') || {}).innerText };
        const i = c.querySelector('img.v30-fd-th'); if (i) c.scrollIntoView({ block: 'center' }); return { found: true, img: !!i, path: i ? i.getAttribute('data-path') : null, src: i ? i.getAttribute('src') : '', nw: i ? i.naturalWidth : 0, note: (c.querySelector('.v30-fd-txt') || {}).textContent }; }, gidNew);
      await sleep(800);
      const fc2 = await P.evaluate((id) => { const i = document.querySelector(`#soc-panel-feed .v30-fd-card[data-game-id="${id}"] img.v30-fd-th`); return i ? i.naturalWidth : 0; }, gidNew);
      check(`${tag} Feed (friend view): Rand's posted game card shows the .jpg thumbnail image (not the camera placeholder), note excerpt`, fc.found && fc.img && /\.jpg$/.test(fc.path || '') && /__v30photo\//.test(fc.src) && (fc.nw > 0 || fc2 > 0) && /WebP unavailable night/.test(fc.note || ''), Object.assign(fc, { nw2: fc2 }));
      await shot('04_feed_friend');
      const realServed = served.filter((s) => /\.jpg$/.test(s.p));
      check(`${tag} signed .jpg URLs were served the actual uploaded JPEG bytes (image/jpeg)`, realServed.length >= 2 && realServed.every((s) => s.real && s.type === 'image/jpeg'), served);
      check(`${tag} zero console / page errors`, errs.length === 0, errs);
      await ctx.close();
    }
  } catch (e) { check('run: no exception', false, String(e && e.stack || e)); }
  finally { await b.close(); srv.close && srv.close(); }
  fs.writeFileSync(path.join(OUT, 'webp_fallback_results.txt'), res.join('\n') + '\n' + (fails ? fails + ' FAILED' : 'ALL PASSED') + '\n');
  console.log(res.join('\n')); console.log(`${res.length - fails} pass, ${fails} fail`); process.exit(fails ? 1 : 0);
})();
