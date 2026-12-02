// v30 game notes + posting (UI, Layout C3). Usage: cd pwtest && node v30_notes.js   (ROOT, PORT, CHROME_PATH optional)
// Gating: v30 absent (signed in, signed out) adds nothing and logs no errors; v30 present: Log sheet note + photo + Log and post,
// History marks, detail Note / Friends (Post, Unpost, failure), Edit note (keep / remove photo), friend read-only view, F1 sheet
// (pages of 10, empty state), pending post retried on 'online', signed photo URLs refreshed after expires_at. Ends with ALL PASSED or N FAILED.
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright-core');
const L = require('./lib262.js');
const chromePath = require('./chrome_path');
const ROOT = process.env.ROOT || path.join(__dirname, '..');
const PORT = +(process.env.PORT || 54630);
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, 'mock-v30.js'), 'utf8');
let PHOTO = null; // made by T.makePhoto() at start (EXIF included)
const results = []; let failed = 0;
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 700) : ''}`); if (!c) failed++; };

const T = require('./v30_seed.js');
const { ME, gid, seed } = T;

async function open(b, { v30 = true, signedIn = true, vp } = {}) {
  const V = vp || { w: 402, h: 874, s: 3, m: true };
  const ctx = await b.newContext({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: V.s, isMobile: V.m, hasTouch: V.m });
  await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
  await ctx.route('**/__v30photo/**', (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(PHOTO) }));
  const s = seed();
  await ctx.addInitScript(T.init, [s, v30]);
  const P = await ctx.newPage(); const errs = [];
  P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  P.on('dialog', (d) => d.accept());
  await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' });
  if (signedIn) { await P.evaluate((u) => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: u, email: 'rand@example.com' } }), ME); await L.sleep(1500); }
  return { ctx, P, errs };
}
const start = T.start;
const logOpen = async (P) => { await P.evaluate(() => window.openEndGameModal()); await L.sleep(400); };
const visBtns = (P, sel) => P.evaluate((sel) => [...document.querySelectorAll(sel + ' button')].filter((x) => x.checkVisibility()).map((x) => ((x.querySelector('.v21-sheet-btn-title') || x).textContent.trim() || x.getAttribute('aria-label'))), sel);
const calls = (P, fn) => P.evaluate((fn) => window.__v30calls.filter((c) => !fn || c[0] === fn), fn);
const hist = (P) => P.evaluate(() => [...document.querySelectorAll('#history-list .v27-hl-card')].map((e) => ({ id: e.dataset.gameId, sid: e.dataset.sharedId || '', marks: [...e.querySelectorAll('.v30-mk')].map((m) => m.className.replace('v30-mk v30-mk-', '')), aria: e.getAttribute('aria-label') })));
const openDetail = async (P, sid) => { await P.evaluate((sid) => window.TallyItV26History.open(sid), sid); await L.sleep(900); };
const detail = (P) => P.evaluate(() => { const r = document.getElementById('v26-hist-sheet'); if (!r || r.hidden) return null; const q = (s) => r.querySelector(s);
  return { note: q('[data-v30="note"] .v30-text') ? q('[data-v30="note"] .v30-text').textContent : null, by: q('.v30-by') ? q('.v30-by').textContent : null, editNote: !!q('[data-v30-act="edit"]'), editGame: !!q('.v26-hist-btn-edit'),
    photo: !!q('.v30-dph'), photoSrc: q('.v30-dph img') ? q('.v30-dph img').getAttribute('src') || '' : '', vis: q('[data-v30="vis"]') ? [...q('[data-v30="vis"] .v30-vtxt').children].map((e) => e.textContent).join(' ') : null,
    vbtn: q('.v30-vbtn') ? q('.v30-vbtn').textContent.trim() : null, del: !!q('.v26-hist-del'), order: [...r.querySelectorAll('.v26-hist-col > *')].map((e) => e.getAttribute('data-v30') || e.className.split(' ')[0]).slice(0, 6) }; });
const closeDetail = async (P) => { await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(200); };
// browser side: every visible control in scope >= 44x44 (a textarea / photo square larger)
const audit44 = (sel) => { const bad = []; document.querySelectorAll(sel + ' button, ' + sel + ' textarea, ' + sel + ' [role=button]').forEach((e) => { if (!e.checkVisibility()) return; const r = e.getBoundingClientRect(); if (r.width < 43.5 || r.height < 43.5) bad.push((e.id || e.className || e.tagName) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }); return bad; };

(async () => {
  const srv = L.serve(ROOT, PORT);
  const b = await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });
  try {
    PHOTO = await T.makePhoto(b);
    check('test photo has EXIF before upload (Make TestCam)', /TestCam/.test(fs.readFileSync(PHOTO).toString('binary')));
    // ---------- 1. v30 absent, signed in: nothing added, no errors ----------
    {
      const { ctx, P, errs } = await open(b, { v30: false });
      await start(P, 'catan'); await logOpen(P);
      const btns = await visBtns(P, '#v21-end-game-modal');
      const dom = await P.evaluate(() => ({ fields: !!document.querySelector('[data-v30-fields]'), post: !!document.getElementById('btn-v30-log-post'), ls: document.getElementById('v21-end-game-modal').className, on: window.TallyItV30.isOn(), html: document.documentElement.classList.contains('tt-v30') }));
      check('gating, v30 absent (signed in): Log sheet is Close | Log game | Keep playing, no note / photo / Log and post in the DOM', JSON.stringify(btns) === '["Close","Log game","Keep playing"]' && !dom.fields && !dom.post && !/v30/.test(dom.ls) && !dom.on && !dom.html, { btns, dom });
      await P.click('#btn-v21-end-save'); await L.sleep(1200);
      await P.click('#nav-history'); await L.sleep(900);
      const h = await hist(P);
      check('gating, v30 absent: History list has no marks and its aria labels are unchanged', h.length >= 2 && h.every((x) => !x.marks.length && /\. Open details$/.test(x.aria) && !/Posted|Has a/.test(x.aria)), h);
      const own = h.find((x) => x.id === 'cg-1');
      await openDetail(P, own ? own.id : gid(1));
      const d = await detail(P);
      check('gating, v30 absent: History detail has no Note or Friends section', d && d.note === null && d.vis === null && !d.editNote, d);
      await closeDetail(P);
      await P.click('#nav-social'); await L.sleep(900);
      const fr = await P.evaluate(() => ({ rows: document.querySelectorAll('#soc-friends-list > .soc-row').length, open: document.querySelectorAll('.v30-fopen').length }));
      check('gating, v30 absent: My Friends rows are unchanged (no open target)', fr.rows === 2 && fr.open === 0, fr);
      const rp = await P.evaluate(() => window.__rpcCalls.filter((f) => ['get_game_note', 'list_friend_games', 'set_game_posted', 'update_game_note'].includes(f)));
      check('gating, v30 absent: one probe (get_game_note) answers PGRST202 and nothing else from v30 is called', rp.length >= 1 && rp.every((f) => f === 'get_game_note') && rp.length <= 3, rp);
      check('gating, v30 absent (signed in): zero console / page errors', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 2. v30 present, signed out: nothing added, no errors, no probe ----------
    {
      const { ctx, P, errs } = await open(b, { v30: true, signedIn: false });
      const st = await P.evaluate(() => ({ on: window.TallyItV30.isOn(), fields: !!document.querySelector('[data-v30-fields]'), probe: window.__rpcCalls.filter((f) => f === 'get_game_note').length }));
      check('gating, signed out: v30 stays off, no fields, no probe', !st.on && !st.fields && st.probe === 0, st);
      check('gating, signed out: zero console / page errors', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 3. v30 present, signed in: Log sheet ----------
    {
      const { ctx, P, errs } = await open(b, { v30: true });
      await start(P, 'catan'); await logOpen(P);
      const btns = await visBtns(P, '#v21-end-game-modal');
      const g = await P.evaluate(() => { const r = (id) => { const e = typeof id === 'string' ? document.querySelector(id) : id; if (!e) return null; const q = e.getBoundingClientRect(); return { x: Math.round(q.left), y: Math.round(q.top), w: Math.round(q.width * 10) / 10, h: Math.round(q.height) }; };
        const hint = document.getElementById('v30-log-hint');
        return { post: r('#btn-v30-log-post'), save: r('#btn-v21-end-save'), keep: r('#btn-v21-end-cancel'), add: r('.v30-add'), note: r('#v30-log-note'), hint: r(hint), hintOne: hint && hint.scrollWidth <= hint.clientWidth, hintTxt: hint && hint.textContent,
          desc: getComputedStyle(document.querySelector('#btn-v21-end-save .v21-sheet-btn-desc')).display, ph: document.getElementById('v30-log-note').placeholder, max: document.getElementById('v30-log-note').getAttribute('data-max'), ml: document.getElementById('v30-log-note').maxLength,
          nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility, describedby: document.getElementById('btn-v30-log-post').getAttribute('aria-describedby') }; });
      check('Log sheet (v30): Close | Add photo | Log and post | Log game | Keep playing', JSON.stringify(btns) === '["Close","Add photo","Log and post","Log game","Keep playing"]', btns);
      check('Log sheet: Log and post left, Log game right, equal halves, both 52px, same row', g.post && g.save && g.post.x < g.save.x && Math.abs(g.post.w - g.save.w) < 0.6 && g.post.h === 52 && g.save.h === 52 && g.post.y === g.save.y, g);
      check('Log sheet: 88px photo square beside the note (16px text, 500 max, game placeholder), one hint line, Keep playing 44px, nav hidden',
        g.add.w === 88 && g.add.h === 88 && g.note.x > g.add.x && g.max === '500' && g.ml === -1 && /Longest Road/.test(g.ph) && g.hintOne && g.hintTxt === 'Posted: friends see date, players, scores, note and photo.' && g.desc === 'none' && g.keep.h >= 44 && g.nav === 'hidden' && g.describedby === 'v30-log-hint', g);
      check('Log sheet: every control >= 44px', (await P.evaluate(audit44, '#v21-end-game-modal')).length === 0, await P.evaluate(audit44, '#v21-end-game-modal'));
      // 500-character cap counted in code points ([...text].length, like the server's char_length); "N left" from 450
      const noteSt = () => P.evaluate(() => { const t = document.getElementById('v30-log-note'), c = document.getElementById('v30-log-count'), sh = document.querySelector('#v21-end-game-modal .v21-modal-sheet').getBoundingClientRect();
        return { cp: Array.from(t.value).length, u16: t.value.length, count: c && !c.hidden ? c.textContent : '', h: Math.round(t.getBoundingClientRect().height), sheetIn: sh.top >= -0.5 && sh.bottom <= innerHeight + 0.5 }; });
      const DIE = '\u{1F3B2}';
      await P.fill('#v30-log-note', 'x'.repeat(449)); await L.sleep(120); const n449 = await noteSt();
      await P.fill('#v30-log-note', 'x'.repeat(488)); await L.sleep(120); const n488 = await noteSt();
      check('note counter: hidden at 449, "12 left" at 488', n449.count === '' && n488.count === '12 left', { n449, n488 });
      await P.fill('#v30-log-note', 'x'.repeat(620)); await L.sleep(120); const n620 = await noteSt();
      check('note cap: 620 typed -> 500 kept, "0 left", field stops at 200px, sheet on screen', n620.cp === 500 && n620.count === '0 left' && n620.h <= 200 && n620.sheetIn, n620);
      await P.fill('#v30-log-note', DIE.repeat(495)); await L.sleep(120); const e495 = await noteSt();
      check('astral characters count 1 each: 495 dice emoji = "5 left" (990 UTF-16 units; maxlength would have stopped at 250)', e495.cp === 495 && e495.u16 === 990 && e495.count === '5 left', e495);
      await P.fill('#v30-log-note', ''); await P.focus('#v30-log-note'); await P.keyboard.insertText('ab' + DIE.repeat(510)); await L.sleep(120); const e510 = await noteSt();
      check('paste of 512 code points is cut to 500 code points, no split emoji, "0 left"', e510.cp === 500 && e510.u16 === 2 + 498 * 2 && e510.count === '0 left' && !(await P.evaluate(() => /[\uD800-\uDBFF]$/.test(document.getElementById('v30-log-note').value))), e510);
      await P.fill('#v30-log-note', ''); await L.sleep(100);
      check('note counter hides again when the note is cleared', (await noteSt()).count === '');
      // photo: re-encoded, <= 1600 edge, < 1 MB, EXIF gone, 176 thumb
      await P.setInputFiles('#v21-end-game-modal .v30-file', PHOTO); await L.sleep(2500);
      const pv = await P.evaluate(() => ({ prev: !document.querySelector('#v21-end-game-modal .v30-prev').hidden, add: document.querySelector('#v21-end-game-modal .v30-add').hidden, under: !document.querySelector('#v21-end-game-modal .v30-under').hidden,
        btns: [...document.querySelectorAll('#v21-end-game-modal .v30-under button')].map((x) => x.textContent.trim()) }));
      check('Log sheet: a picked photo shows in the square with Replace and Remove under it', pv.prev && pv.add && pv.under && pv.btns.join() === 'Replace,Remove', pv);
      const proc = await P.evaluate(async (b64) => { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); const f = new File([u], 'x.jpg', { type: 'image/jpeg' }); const p = await window.TallyItV30._processImage(f);
        const t = new Uint8Array(await p.blob.arrayBuffer()); const s = String.fromCharCode.apply(null, Array.from(t.slice(0, 8192)));
        return { type: p.type, size: p.blob.size, w: p.w, h: p.h, thumb: p.thumb && p.thumb.type, exif: /Exif|TestCam|GPS-Leak/.test(s) }; }, fs.readFileSync(PHOTO).toString('base64'));
      check('photo: re-encoded webp, longest edge 1600, under 1 MB, EXIF stripped, webp thumbnail', proc.type === 'image/webp' && Math.max(proc.w, proc.h) === 1600 && proc.size < 1000000 && !proc.exif && proc.thumb === 'image/webp', proc);
      await P.fill('#v30-log-note', 'Robber sat on the 8 all night.');
      await P.click('#btn-v30-log-post'); await L.sleep(2500);
      const ups = await calls(P, 'upload'), un = await calls(P, 'update_game_note'), sp = await calls(P, 'set_game_posted');
      const db = await P.evaluate(() => { const d = JSON.parse(sessionStorage.getItem('__sdb')); const g = d.games.find((x) => x.client_game_id && !/^cg-/.test(x.client_game_id)); return g ? { id: g.id, is_posted: g.is_posted, has_photo: g.has_photo, has_note: g.has_note } : null; });
      const obj = await P.evaluate(() => window.__v30db().objects);
      const upMeta = ups.map((u) => obj[u[1].path]);
      check('Log and post: the game is saved and posted (is_posted rides the adapter upsert: no set_game_posted call; or exactly one set_game_posted(true) with an older adapter), and its note + photo + thumb attach', db && db.is_posted === true && (sp.length === 0 || (sp.length === 1 && sp[0][1].p_posted === true)) && un.length === 1 && un[0][1].p_note === 'Robber sat on the 8 all night.'
        && /\.webp$/.test(un[0][1].p_photo_path) && /\.webp$/.test(un[0][1].p_thumb_path) && un[0][1].p_photo_path.startsWith(db.id + '/') && ups.length === 2, { db, sp, un, ups });
      check('Log and post: uploads are webp, under 1 MB, no EXIF', upMeta.every((m) => m && m.type === 'image/webp' && m.size < 1000000 && !m.exifMarker), upMeta);
      const shut = await P.evaluate(() => ({ hidden: document.getElementById('v21-end-game-modal').hidden, game: !!window.ScoreTracker.getState().currentGame }));
      check('Log and post: the sheet closes and the game is logged', shut.hidden && !shut.game, shut);
      // plain Log game: private, note saved
      await start(P, 'qwirkle'); await logOpen(P);
      const reset = await P.evaluate(() => ({ note: document.getElementById('v30-log-note').value, prev: document.querySelector('#v21-end-game-modal .v30-prev').hidden, post: document.getElementById('btn-v30-log-post').textContent.trim() }));
      check('Log sheet reopens empty (no note, no photo) with Log and post ready', reset.note === '' && reset.prev && reset.post === 'Log and post', reset);
      await P.fill('#v30-log-note', 'Private qwirkle night.');
      await P.click('#btn-v21-end-save'); await L.sleep(2000);
      const sp2 = await calls(P, 'set_game_posted'), un2 = await calls(P, 'update_game_note');
      const db2 = await P.evaluate(() => { const d = JSON.parse(sessionStorage.getItem('__sdb')); const g = d.games.filter((x) => x.game_type === 'qwirkle' && !/^cg-/.test(x.client_game_id)).pop(); return g ? { is_posted: !!g.is_posted, id: g.id } : null; });
      check('Log game (default): private, no set_game_posted, note attached without a photo', db2 && db2.is_posted === false && sp2.length === sp.length && un2.length === 2 && un2[1][1].p_note === 'Private qwirkle night.' && un2[1][1].p_photo_path === null, { db2, sp2, un2 });
      // ---------- History list marks ----------
      await P.click('#nav-history'); await L.sleep(1500);
      const h = await hist(P);
      const mine = h.find((x) => x.sid === db.id), q = h.find((x) => x.sid === db2.id), g1 = h.find((x) => x.sid === gid(1)), g2 = h.find((x) => x.sid === gid(2));
      check('History list: posted mark then camera on the posted game with a photo; aria says so', mine && mine.marks.join() === 'posted,photo' && /won by [^.]+\. Posted to friends\. Has a photo\. Open details$/.test(mine.aria), mine);
      check('History list: a private game with a note shows only the note mark', q && q.marks.join() === 'note' && /\. Has a note\. Open details$/.test(q.aria), q);
      check('History list: a friend-recorded posted game you played shows the posted mark too', g2 && g2.marks.join() === 'posted,note', g2);
      check('History list: seeded posted game with photo', g1 && g1.marks.join() === 'posted,photo', g1);
      const mk = await P.evaluate(() => { const m = document.querySelector('#history-list .v30-mk'); const r = m.getBoundingClientRect(); const s = m.querySelector('svg'); return { w: Math.round(r.width), hidden: m.getAttribute('aria-hidden'), stroke: s.getAttribute('stroke-width'), inDate: !!m.closest('.v27-hl-dt') }; });
      check('History list marks: 16px (guide icon scale), aria-hidden, 1.75 stroke, after the date', mk.w === 16 && mk.hidden === 'true' && mk.stroke === '1.75' && mk.inDate, mk);
      // ---------- detail: recorder ----------
      await P.click(`#history-list .v27-hl-card[data-shared-id="${db.id}"]`); await L.sleep(1500);
      let d = await detail(P);
      check('detail (recorder): Note under Winner with text + photo, Edit note, Friends "Posted to friends" + Unpost', d && d.note === 'Robber sat on the 8 all night.' && d.photo && /__v30photo/.test(d.photoSrc) && d.editNote && /^Posted to friends Friends of every player see/.test(d.vis) && d.vbtn === 'Unpost'
        && d.order.indexOf('note') === d.order.indexOf('v26-hist-winner') + 1 && d.order.indexOf('vis') === d.order.indexOf('note') + 1, d);
      check('detail (recorder): signed URL asked for 600 s (thumb)', (await calls(P, 'sign')).some((c) => c[1].ttl === 600 && /\.webp$/.test(c[1].path)), await calls(P, 'sign'));
      check('detail (recorder): every control >= 44px', (await P.evaluate(audit44, '#v26-hist-sheet')).length === 0, await P.evaluate(audit44, '#v26-hist-sheet'));
      await P.click('.v30-vbtn'); await L.sleep(800);
      d = await detail(P);
      const sp3 = await calls(P, 'set_game_posted');
      check('Unpost: one tap, no confirm, card flips to Private / Post to friends', /^Private Only the players can see this game\.$/.test(d.vis) && d.vbtn === 'Post to friends' && sp3[sp3.length - 1][1].p_posted === false, { d, last: sp3[sp3.length - 1] });
      await P.evaluate(() => sessionStorage.setItem('__v30_post_fail', '1'));
      await P.click('.v30-vbtn'); await L.sleep(800);
      d = await detail(P);
      check('Post failure: card keeps Private with "Couldn\'t update. Try again."', /^Private Couldn.t update\. Try again\.$/.test(d.vis) && d.vbtn === 'Post to friends', d);
      await P.evaluate(() => sessionStorage.removeItem('__v30_post_fail'));
      await P.click('.v30-vbtn'); await L.sleep(800);
      d = await detail(P);
      check('Post again: Posted to friends', /^Posted to friends/.test(d.vis) && d.vbtn === 'Unpost', d);
      // full-screen photo: refreshes an expired URL
      await P.evaluate(() => { window.TallyItV30._urls.forEach((v) => { v.expires_at = Date.now() - 1000; }); });
      const signs0 = (await calls(P, 'sign')).length;
      await P.click('.v30-dph'); await L.sleep(900);
      const vw = await P.evaluate(() => { const v = document.getElementById('v30-viewer'); return v && { img: !!v.querySelector('img[src*="__v30photo"]'), top: v.querySelector('.v30-viewer-top').textContent, bg: getComputedStyle(v).backgroundColor, focus: document.activeElement && document.activeElement.textContent.trim() }; });
      const signs1 = await calls(P, 'sign');
      check('full-screen photo: solid black, full photo by fresh signed URL (expired one never reused), Close focused', vw && vw.img && vw.bg === 'rgb(0, 0, 0)' && signs1.length > signs0 && !/\.webp$/.test('') && vw.focus === 'Close', { vw, signs: signs1.slice(signs0) });
      await P.keyboard.press('Escape'); await L.sleep(300);
      check('full-screen photo: Escape closes it, detail stays', await P.evaluate(() => !document.getElementById('v30-viewer') && !document.getElementById('v26-hist-sheet').hidden));
      // Edit note: keep photo
      await P.click('[data-v30-act="edit"]'); await L.sleep(800);
      const ed = await P.evaluate(() => { const m = document.getElementById('v30-edit'); return { open: !m.hidden, note: m.querySelector('textarea').value, prev: !m.querySelector('.v30-prev').hidden, btns: [...m.querySelectorAll('button')].filter((x) => x.checkVisibility()).map((x) => ((x.querySelector('.v21-sheet-btn-title') || x).textContent.trim() || x.getAttribute('aria-label'))), nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility }; });
      check('Edit note sheet: same fields, Replace / Remove, Save note / Cancel, nav hidden', ed.open && ed.note === 'Robber sat on the 8 all night.' && ed.prev && JSON.stringify(ed.btns) === '["Close","Replace","Remove","Save note","Cancel"]' && ed.nav === 'hidden', ed);
      check('Edit note sheet: every control >= 44px', (await P.evaluate(audit44, '#v30-edit')).length === 0, await P.evaluate(audit44, '#v30-edit'));
      // over-length note (server note_too_long): the existing failure line, the sheet stays open, nothing saved
      const before5 = (await calls(P, 'update_game_note')).length;
      await P.evaluate(() => sessionStorage.setItem('__v30_note_cap', '20'));
      await P.fill('#v30-edit-note', 'This note is longer than twenty characters.');
      await P.click('#btn-v30-edit-save'); await L.sleep(1000);
      const tl = await P.evaluate(() => { const m = document.getElementById('v30-edit'), e = m.querySelector('.v30-err'); return { open: !m.hidden, err: e && !e.hidden ? e.textContent : '', saveTxt: document.querySelector('#btn-v30-edit-save .v21-sheet-btn-title').textContent }; });
      const un5 = (await calls(P, 'update_game_note')).slice(before5);
      check('Edit note: server note_too_long -> "Couldn\'t save. Notes can be up to 500 characters.", sheet stays open, nothing saved', tl.open && tl.err === 'Couldn\u2019t save. Notes can be up to 500 characters.' && tl.saveTxt === 'Save note' && un5.length === 1 && (await detail(P)).note === 'Robber sat on the 8 all night.', { tl, un5: un5.length });
      await P.evaluate(() => sessionStorage.removeItem('__v30_note_cap'));
      await P.fill('#v30-edit-note', DIE.repeat(500)); await L.sleep(120);
      const e500 = await P.evaluate(() => ({ cp: Array.from(document.getElementById('v30-edit-note').value).length, count: document.getElementById('v30-edit-count').textContent }));
      check('Edit note: same code-point cap and counter (500 emoji = "0 left")', e500.cp === 500 && e500.count === '0 left', e500);
      await P.fill('#v30-edit-note', 'Robber sat on the 8 all night. Kit won the last trade.');
      await P.click('#btn-v30-edit-save'); await L.sleep(1000);
      const un3 = (await calls(P, 'update_game_note')).pop();
      d = await detail(P);
      check('Edit note save (text only): current photo + thumb are resent (not cleared), expected updated_at sent, detail updates', un3[1].p_photo_path === un[0][1].p_photo_path && un3[1].p_thumb_path === un[0][1].p_thumb_path && !!un3[1].p_expected_updated_at && d.note === 'Robber sat on the 8 all night. Kit won the last trade.' && d.photo, { un3, d });
      await P.click('[data-v30-act="edit"]'); await L.sleep(600);
      await P.click('#v30-edit [data-v30-act="remove"]'); await L.sleep(200);
      await P.click('#btn-v30-edit-save'); await L.sleep(1000);
      const un4 = (await calls(P, 'update_game_note')).pop(); d = await detail(P);
      check('Edit note: Remove photo sends no photo, note stays, photo gone', un4[1].p_photo_path === null && un4[1].p_thumb_path === null && d.note && !d.photo, { un4, d });
      await P.click('[data-v30-act="edit"]'); await L.sleep(600);
      await P.keyboard.press('Escape'); await L.sleep(300);
      check('Edit note: Escape closes only the edit sheet', await P.evaluate(() => document.getElementById('v30-edit').hidden && !document.getElementById('v26-hist-sheet').hidden));
      await closeDetail(P);
      // detail: player (Audrey recorded, Rand played)
      await openDetail(P, h.find((x) => x.sid === gid(2)).id);
      d = await detail(P);
      check('detail (player, not recorder): note read-only "By Audrey", no Edit note, no Friends card', d && d.note === 'Two Qwirkles for Audrey.' && d.by === 'By Audrey' && !d.editNote && d.vis === null, d);
      await closeDetail(P);
      // ---------- F1 ----------
      await P.click('#nav-social'); await L.sleep(1200);
      const rows = await P.evaluate(() => [...document.querySelectorAll('#soc-friends-list .v30-fopen')].map((b) => ({ l: b.getAttribute('aria-label'), h: Math.round(b.getBoundingClientRect().height), inc: !!b.closest('.soc-row').querySelector('.soc-row-actions button') })));
      check('Friends: each friend row opens that friend (button, "Open <name>: posted games", >= 44px), Include / Remove stay', rows.length === 2 && rows.every((r) => r.h >= 44 && /^Open (Audrey|Zach): posted games$/.test(r.l) && r.inc), rows);
      await P.click('.v30-fopen[aria-label^="Open Audrey"]'); await L.sleep(1200);
      let fs1 = await P.evaluate(() => { const s = document.getElementById('v30-fs'); return s && { t: s.querySelector('.v30-fs-title').textContent, sub: s.querySelector('.v30-fs-sub').textContent, cnt: s.querySelector('.v30-fs-count').textContent, cards: s.querySelectorAll('.v27-hl-card').length,
        you: s.querySelectorAll('.v30-you').length, more: !!s.querySelector('[data-v30-more]'), posted: s.querySelectorAll('.v30-mk-posted').length, notes: s.querySelectorAll('.v30-mk-note,.v30-mk-photo').length, nav: getComputedStyle(document.querySelector('.bottom-nav')).visibility,
        first: s.querySelector('.v27-hl-card').getAttribute('aria-label') }; });
      check('F1: Audrey\'s posted games, 10 of 14, full cards, "You were not in this game" on the others, Show more, nav hidden', fs1 && fs1.t === 'Audrey' && fs1.sub === 'Friend \u00b7 Code AUD-4821' && fs1.cnt === '10 of 14' && fs1.cards === 10 && fs1.you === 8 && fs1.more && fs1.posted === 0 && fs1.nav === 'hidden', fs1);
      check('F1: private games never listed (list_friend_games is posted only)', !(await P.evaluate(() => !!document.querySelector('#v30-fs .v27-hl-card[data-game-id="' + 'bbbbbbbb-0000-4000-8000-000000000015' + '"]'))));
      check('F1: every control >= 44px', (await P.evaluate(audit44, '#v30-fs')).length === 0, await P.evaluate(audit44, '#v30-fs'));
      await P.click('#v30-fs [data-v30-more]'); await L.sleep(1000);
      fs1 = await P.evaluate(() => { const s = document.getElementById('v30-fs'); return { cards: s.querySelectorAll('.v27-hl-card').length, cnt: s.querySelector('.v30-fs-count').textContent, end: (s.querySelector('.v30-fs-end') || {}).textContent || '', more: !!s.querySelector('[data-v30-more]') }; });
      const lf = await calls(P, 'list_friend_games');
      check('F1: Show more loads the next page (keyset cursor, 10 per page) and ends with a quiet end line', fs1.cards === 14 && fs1.cnt === '14 of 14' && !fs1.more && /14 posted games/.test(fs1.end) && lf.length === 2 && lf[0][1].p_limit === 10 && lf[1][1].p_before_ended_at && lf[1][1].p_before_id, { fs1, lf });
      // friend view: a game Rand did not play
      await P.click(`#v30-fs .v27-hl-card[data-game-id="${gid(3)}"]`); await L.sleep(1500);
      d = await detail(P);
      check('friend view: read-only detail, note "By Audrey", no Edit, no Edit note, no Friends card, no Delete', d && d.note === 'Maya shot the moon.' && d.by === 'By Audrey' && !d.editNote && !d.editGame && d.vis === null && !d.del, d);
      const fz = await P.evaluate(() => { const r = document.getElementById('v26-hist-sheet'), s = document.getElementById('v30-fs'); return { top: +getComputedStyle(r).zIndex > +getComputedStyle(s).zIndex, ro: !!r.querySelector('.v26-hist-ro') }; });
      check('friend view opens above the F1 sheet', fz.top && fz.ro, fz);
      await closeDetail(P);
      await P.click('#v30-fs [data-v30-x]'); await L.sleep(300);
      check('F1: Back closes the sheet and returns focus to the friend row', await P.evaluate(() => !document.getElementById('v30-fs') && document.activeElement && document.activeElement.classList.contains('v30-fopen')));
      await P.click('.v30-fopen[aria-label^="Open Zach"]'); await L.sleep(1000);
      const em = await P.evaluate(() => { const s = document.getElementById('v30-fs'); return s && s.querySelector('.v30-fs-empty') && s.querySelector('.v30-fs-empty').textContent; });
      check('F1 empty state: "Zach hasn\'t posted a game yet."', /^Zach hasn.t posted a game yet\.Games show here when Zach picks Log and post\.$/.test(em || ''), em);
      await P.keyboard.press('Escape'); await L.sleep(300);
      check('F1: Escape closes it', await P.evaluate(() => !document.getElementById('v30-fs')));
      // ---------- pending post: retried on 'online' ----------
      await P.evaluate(() => sessionStorage.setItem('__v30_post_fail', '1'));
      await start(P, 'hearts', ['Audrey', 'Kit', 'Zoe']); await logOpen(P);
      await P.click('#btn-v30-log-post'); await L.sleep(1800);
      const pend = await P.evaluate(() => window.TallyItV30._pending.all());
      const pk = Object.keys(pend); const pj = pend[pk[0]];
      check('Log and post while the post call fails: game logged privately, post kept pending', pk.length === 1 && pj.posted && !pj.postedDone && !pj.failed && pj.sid, pend);
      await P.evaluate(() => sessionStorage.removeItem('__v30_post_fail'));
      await P.evaluate(() => window.dispatchEvent(new Event('online'))); await L.sleep(1500);
      const after = await P.evaluate((sid) => ({ pend: window.TallyItV30._pending.all(), posted: JSON.parse(sessionStorage.getItem('__sdb')).games.find((g) => g.id === sid).is_posted }), pj.sid);
      check('pending post: sent again on "online", then cleared', Object.keys(after.pend).length === 0 && after.posted === true, after);
      // exhausted retries -> the one status line
      await P.evaluate(() => sessionStorage.setItem('__v30_post_fail', '1'));
      await start(P, 'spoons', ['Audrey', 'Kit', 'Zoe']); await logOpen(P);
      await P.click('#btn-v30-log-post'); await L.sleep(1500);
      for (let i = 0; i < 6; i++) { await P.evaluate(() => window.TallyItV30.retryPending(true)); await L.sleep(400); }
      await P.click('#nav-history'); await L.sleep(1200);
      const stl = await P.evaluate(() => { const p = document.getElementById('v30-status'); return p && !p.hidden ? p.textContent : null; });
      check('post never went through: History shows "Logged, but not posted. Post it from History when you\'re back online."', stl === 'Logged, but not posted. Post it from History when you\u2019re back online.', stl);
      await P.evaluate(() => sessionStorage.removeItem('__v30_post_fail'));
      // note_too_long on Log and post: the game stays logged and posted, the note is not saved, and the status line says so
      await P.evaluate(() => { const a = window.TallyItV30._pending.all(); Object.keys(a).forEach((k) => { a[k].seen = true; window.TallyItV30._pending.put(k, a[k]); }); sessionStorage.setItem('__v30_note_cap', '20'); });
      await start(P, 'flip7', ['Audrey', 'Kit', 'Zoe']); await logOpen(P);
      await P.fill('#v30-log-note', 'This note is longer than twenty characters.');
      await P.click('#btn-v30-log-post'); await L.sleep(1800);
      await P.click('#nav-history'); await L.sleep(1200);
      const tlj = await P.evaluate(() => { const p = document.getElementById('v30-status'), d = JSON.parse(sessionStorage.getItem('__sdb')), g = d.games.filter((x) => x.game_type === 'flip7').pop(), v = JSON.parse(sessionStorage.getItem('__v30db') || '{}');
        return { line: p && !p.hidden ? p.textContent : null, logged: !!g, posted: g && g.is_posted, note: g && v.notes ? v.notes[g.id] || null : 'n/a' }; });
      check('note_too_long on Log and post: game logged and posted, note not saved, line "Logged and posted, but the note wasn\'t saved. Notes can be up to 500 characters; edit it from History."',
        tlj.line === 'Logged and posted, but the note wasn\u2019t saved. Notes can be up to 500 characters; edit it from History.' && tlj.logged && tlj.posted === true && !tlj.note, tlj);
      await P.evaluate(() => sessionStorage.removeItem('__v30_note_cap'));
      check('v30 present: zero console / page errors through the whole flow', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 3b. iPhone Safari: canvas WebP encoding is unavailable (toBlob('image/webp') -> null / PNG): JPEG photo and JPEG thumbnail ----------
    {
      const { ctx, P, errs } = await open(b, { v30: true });
      await P.evaluate(() => { const o = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function (cb, type, q) { if (type === 'image/webp') return cb(window.__webpPng ? new Blob([new Uint8Array(8)], { type: 'image/png' }) : null); return o.call(this, cb, type, q); }; });
      for (const mode of ['null', 'png']) {
        await P.evaluate((m) => { window.__webpPng = m === 'png'; window.__v30calls.length = 0; }, mode);
        await start(P, 'catan'); await logOpen(P);
        await P.setInputFiles('#v21-end-game-modal .v30-file', PHOTO); await L.sleep(2500);
        await P.fill('#v30-log-note', 'iPhone night (' + mode + ').');
        await P.click('#btn-v30-log-post'); await L.sleep(2500);
        const ups = await calls(P, 'upload'), un = (await calls(P, 'update_game_note')).pop(), obj = await P.evaluate(() => window.__v30db().objects);
        const meta = ups.map((u) => obj[u[1].path]);
        const RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;
        check('WebP encode fails (' + mode + '): photo and thumbnail go up as JPEG (.jpg, image/jpeg, < 1 MiB), note saved with both .jpg paths (distinct, contract regex)',
          ups.length === 2 && meta.every((m) => m && m.type === 'image/jpeg' && m.size < 1048576) && un && /\.jpg$/.test(un[1].p_photo_path) && /\.jpg$/.test(un[1].p_thumb_path) && un[1].p_photo_path !== un[1].p_thumb_path
          && RE.test(un[1].p_photo_path) && RE.test(un[1].p_thumb_path) && un[1].p_note === 'iPhone night (' + mode + ').', { ups: ups.map((u) => u[1].path), meta, un });
      }
      // a server whose SQL is not live (jpg thumbs rejected): one retry without the thumbnail, the photo and note are kept
      await P.evaluate(() => { sessionStorage.setItem('__v30_thumb_webp_only', '1'); window.__webpPng = false; window.__v30calls.length = 0; });
      await start(P, 'catan'); await logOpen(P);
      await P.setInputFiles('#v21-end-game-modal .v30-file', PHOTO); await L.sleep(2500);
      await P.fill('#v30-log-note', 'Server without the jpg thumb SQL.');
      await P.click('#btn-v30-log-post'); await L.sleep(2800);
      const unr = await calls(P, 'update_game_note');
      check('thumb_path rejected: exactly one retry with p_thumb_path null, same photo and note, the game is logged', unr.length === 2 && /\.jpg$/.test(unr[0][1].p_thumb_path) && unr[1][1].p_thumb_path === null && unr[1][1].p_photo_path === unr[0][1].p_photo_path && unr[1][1].p_note === 'Server without the jpg thumb SQL.', unr.map((u) => u[1]));
      check('WebP fallback: zero console / page errors', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 4. desktop 1440: Log sheet and F1 in the 560 column ----------
    {
      const { ctx, P, errs } = await open(b, { v30: true, vp: { w: 1440, h: 900, s: 1, m: false } });
      await start(P, 'rummikub'); await logOpen(P);
      const g = await P.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { sheet: Math.round(r('#v21-end-game-modal .v21-modal-sheet').width), post: r('#btn-v30-log-post').width, save: r('#btn-v21-end-save').width, h: r('#btn-v30-log-post').height }; });
      check('desktop: Log sheet keeps the 440 sheet, equal halves', g.sheet === 440 && Math.abs(g.post - g.save) < 0.6 && g.h === 52, g);
      await P.evaluate(() => window.TallyLogSheet.keepPlaying());
      await P.click('#nav-social'); await L.sleep(1200);
      await P.click('.v30-fopen[aria-label^="Open Audrey"]'); await L.sleep(1200);
      const col = await P.evaluate(() => Math.round(document.querySelector('#v30-fs .v30-fs-col').getBoundingClientRect().width));
      check('desktop: F1 sheet content sits in the 560 column', col === 560, col);
      check('desktop: zero console / page errors', errs.length === 0, errs);
      await ctx.close();
    }
  } catch (e) { check('harness crashed: ' + (e && e.stack || e).toString().slice(0, 400), false); }
  await b.close(); srv.close();
  console.log(results.join('\n'));
  console.log(failed ? failed + ' FAILED' : 'ALL PASSED (' + results.length + ' checks)');
  process.exit(failed ? 1 : 0);
})();
