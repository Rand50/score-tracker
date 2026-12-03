// v30 Friends Feed (option 3: Feed | Friends | Groups inside the Friends tab). Usage: cd pwtest && node v30_feed.js
// Gating: feed RPC absent, v30 absent, signed out -> the Friends tab is what it is today (2 segments, profile card on top), no errors.
// Feed live (mock list_feed_games per the backend spec): opening segment rule, cards (poster line, "with <friend>", excerpt, thumb,
// "you", "You played in this game"), pages of 10 + end, Refresh, 60s auto-refresh, open read-only detail / own History entry,
// error, load-more error, offline (cached page), cache cleared on sign-out, both empty states, batch photo links, layout.
const path = require('path'), fs = require('fs');
const { chromium } = require('playwright-core');
const L = require('./lib262.js');
const chromePath = require('./chrome_path');
const ROOT = process.env.ROOT || path.join(__dirname, '..');
const PORT = +(process.env.PORT || 54640);
const MOCK = fs.readFileSync(path.join(__dirname, 'mock-social.js'), 'utf8') + '\n' + fs.readFileSync(path.join(__dirname, 'mock-v30.js'), 'utf8');
let PHOTO = null;
const results = []; let failed = 0;
const check = (n, c, x) => { results.push(`${c ? 'PASS' : 'FAIL'} ${n}${!c && x !== undefined ? ' :: ' + JSON.stringify(x).slice(0, 900) : ''}`); if (!c) failed++; };
const T = require('./v30_seed.js');
const { ME, DEE, gid } = T;

async function open(b, { v30 = true, feed = true, signedIn = true, vp, data, pre } = {}) {
  const V = vp || { w: 402, h: 874, s: 3, m: true };
  const ctx = await b.newContext({ viewport: { width: V.w, height: V.h }, deviceScaleFactor: V.s, isMobile: V.m, hasTouch: V.m });
  await ctx.route('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2', (r) => r.fulfill({ status: 200, contentType: 'application/javascript', body: MOCK }));
  await ctx.route('**/__v30photo/**', (r) => r.fulfill({ status: 200, contentType: 'image/jpeg', body: fs.readFileSync(PHOTO) }));
  await ctx.addInitScript(T.init, [data || T.feedSeed(), v30, feed]);
  if (pre) await ctx.addInitScript(pre);
  const P = await ctx.newPage(); const errs = [];
  P.on('pageerror', (e) => errs.push('pageerror: ' + e.message)); P.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  P.on('dialog', (d) => d.accept());
  await P.goto(`http://localhost:${PORT}/game_tracker.html`, { waitUntil: 'networkidle' });
  if (signedIn) { await P.evaluate((u) => window.__fireAuth('SIGNED_IN', { access_token: 'x', user: { id: u, email: 'rand@example.com' } }), ME); await L.sleep(1800); }
  return { ctx, P, errs };
}
const friends = async (P) => { await P.evaluate(() => window.showView('new')); await L.sleep(200); await P.evaluate(() => window.showView('social')); await L.sleep(1500); };
const calls = (P, fn) => P.evaluate((fn) => window.__v30calls.filter((c) => !fn || c[0] === fn), fn);
const shape = (P) => P.evaluate(() => {
  const v = document.getElementById('view-social'), tabs = v.querySelector('.soc-tabs'), pf = document.getElementById('soc-panel-friends'), prof = v.querySelector('.soc-profile-card');
  const shown = (id) => { const e = document.getElementById(id); return !!(e && !e.hidden && e.checkVisibility()); };
  return { tabs: [...tabs.querySelectorAll('.soc-tab')].map((t) => t.textContent.trim().replace(/\s*\d+$/, '')), active: (tabs.querySelector('.soc-tab.active') || {}).id || '',
    profInFriends: pf.contains(prof), profBeforeTabs: prof.nextElementSibling === tabs, afterPending: prof.previousElementSibling && prof.previousElementSibling.id === 'soc-pending-card',
    feed: shown('soc-panel-feed'), fr: shown('soc-panel-friends'), gr: shown('soc-panel-groups'), seg3: tabs.classList.contains('v30-seg3'),
    kids: [...v.children].map((e) => e.id || e.className.split(' ')[0]).join('|') };
});
const cards = (P) => P.evaluate(() => [...document.querySelectorAll('#soc-panel-feed .v30-fd-card')].map((c) => ({ id: c.dataset.gameId, game: c.dataset.game, by: (c.querySelector('.v30-fd-by') || {}).textContent || '',
  note: (c.querySelector('.v30-fd-txt') || {}).textContent || '', th: c.querySelector('.v30-fd-th') ? (c.querySelector('img.v30-fd-th') ? 'img:' + (c.querySelector('img.v30-fd-th').getAttribute('src') || '') : 'ph') : '',
  mine: c.getAttribute('data-fd-mine') === '1', played: !!c.querySelector('.v30-fd-ft'), you: [...c.querySelectorAll('.v30-fd-you')].map((y) => y.parentElement.firstChild.textContent.trim()), marks: c.querySelectorAll('.v30-mk').length, shared: /Shared by/.test(c.textContent),
  aria: c.getAttribute('aria-label'), lines: (() => { const t = c.querySelector('.v30-fd-txt'); if (!t) return 0; return Math.round(t.getBoundingClientRect().height / parseFloat(getComputedStyle(t).lineHeight)); })() })));
const panelText = (P) => P.evaluate(() => (document.getElementById('soc-panel-feed') || {}).innerText || '');
const audit = (sel) => { const bad = []; document.querySelectorAll(sel + ' button, ' + sel + ' [role=button], ' + sel + ' [role=tab]').forEach((e) => { if (!e.checkVisibility()) return; const r = e.getBoundingClientRect(); if (r.width < 43.5 || r.height < 43.5) bad.push((e.id || e.className || e.tagName) + ' ' + Math.round(r.width) + 'x' + Math.round(r.height)); }); return bad; };

(async () => {
  const srv = L.serve(ROOT, PORT);
  const b = await chromium.launch({ executablePath: chromePath(), args: ['--no-sandbox'] });
  try {
    PHOTO = await T.makePhoto(b);
    // ---------- 1. gating: the Friends tab is unchanged whenever the Feed is not available ----------
    let base = null;
    {
      const { ctx, P, errs } = await open(b, { v30: false, feed: false }); await friends(P);
      base = await shape(P);
      check('gating, v30 absent: Friends | Groups, profile card above the control, no Feed', JSON.stringify(base.tabs) === '["Friends","Groups"]' && base.profBeforeTabs && !base.seg3 && base.active === 'soc-tab-friends' && base.fr, base);
      check('gating, v30 absent: no list_feed_games call, no console errors', (await calls(P, 'list_feed_games')).length === 0 && errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { v30: true, feed: false }); await friends(P);
      const s = await shape(P);
      check('gating, v30 live but list_feed_games missing (PGRST202): Friends tab identical to today (same children, 2 segments)', JSON.stringify(s) === JSON.stringify(base) && await P.evaluate(() => !document.getElementById('soc-tab-feed') && !document.getElementById('soc-panel-feed')), { s, base });
      check('gating, feed missing: F1 still opens from a friend row; no console errors', await P.evaluate(() => !!document.querySelector('.v30-fopen')) && errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { v30: false, feed: true }); await friends(P);
      check('gating, feed RPC present but v30 absent: no Feed', JSON.stringify((await shape(P)).tabs) === '["Friends","Groups"]' && errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { signedIn: false }); await friends(P);
      const s = await shape(P);
      check('gating, signed out: no Feed, no feed call, no errors', JSON.stringify(s.tabs) === '["Friends","Groups"]' && s.profBeforeTabs && (await calls(P, 'list_feed_games')).length === 0 && errs.length === 0, { s, errs });
      await ctx.close();
    }
    // ---------- 2. Feed live ----------
    {
      const { ctx, P, errs } = await open(b);
      check('prefetch: first page is fetched once v30 is live (p_limit 10, no cursor)', JSON.stringify((await calls(P, 'list_feed_games'))[0]) === JSON.stringify(['list_feed_games', { p_before_posted_at: null, p_before_id: null, p_limit: 10 }]), await calls(P, 'list_feed_games'));
      const opens = []; await P.exposeFunction('__fdOpen', (id) => { opens.push(id); });
      await P.evaluate(() => { const D = window.TallyItV26History; const o = D.open; D.open = function (id, opt) { window.__fdOpen(id); return o.call(this, id, opt); }; });
      await friends(P);
      let s = await shape(P);
      check('Friends opens on Feed (no requests): Feed | Friends | Groups, Feed active, only the Feed panel shows', JSON.stringify(s.tabs) === '["Feed","Friends","Groups"]' && s.active === 'soc-tab-feed' && s.feed && !s.fr && !s.gr && s.seg3, s);
      check('profile card moved into the Friends segment, after Incoming Requests', s.profInFriends && s.afterPending, s);
      check('active segment is a solid fill (no gradient)', await P.evaluate(() => getComputedStyle(document.querySelector('#soc-tab-feed')).backgroundImage === 'none'));
      await L.sleep(800);
      let c = await cards(P);
      check('page 1: 10 cards, newest post first; own post (21) first, no-friend and own-seat-only games excluded', JSON.stringify(c.map((x) => x.id)) === JSON.stringify([21, 16, 17, 18, 2, 3, 4, 5, 6, 7].map(gid)), c.map((x) => x.id));
      check('own card: quiet "You posted 1h ago" in place of a friend name, no "with", not a chip', c[0].id === gid(21) && c[0].by === 'You posted 1h ago' && c[0].mine && !c[0].played && /You posted /.test(c[0].aria) && !/You played/.test(c[0].aria), c[0]);
      check('card: non-friend poster reads "Dee posted 2h ago · with Zach"', c[1].by === 'Deeposted 2h ago \u00b7 with Zach', c[1].by);
      check('card: friend poster has no "with" ("Zach posted 5h ago")', c[2].by === 'Zachposted 5h ago', c[2].by);
      check('a game you sat in where no friend played or recorded is not in the Feed', !c.some((x) => x.id === gid(20)));
      check('card: note excerpt clamps to 2 lines and ends with an ellipsis when truncated', c[2].lines === 2 && /\u2026$/.test(c[2].note) && c[1].lines >= 1 && c[1].lines <= 2, [c[2].lines, c[2].note.slice(-20), c[1].lines]);
      check('card: 64px thumbs load from one batch of signed links (ttl 600)', c[0].th === '' && c[1].th.startsWith('img:/__v30photo/') && c[2].th.startsWith('img:/__v30photo/') && c[3].th.startsWith('img:/__v30photo/') && (await calls(P, 'signMany')).length >= 1 && (await calls(P, 'signMany'))[0][1].ttl === 600 && (await calls(P, 'signMany'))[0][1].paths.length === 3, { th: c.slice(0, 3).map((x) => x.th), s: await calls(P, 'signMany') });
      const th = await P.evaluate(() => { const r = document.querySelector('#soc-panel-feed img.v30-fd-th').getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; });
      check('thumb is 64 x 64', th[0] === 64 && th[1] === 64, th);
      check('card: "You played in this game" and "you" only where the viewer played', c[2].played && c[4].played && !c[1].played && !c[5].played && !c[0].played && JSON.stringify(c[2].you) === '["Rand"]' && c[1].you.length === 0, c.map((x) => [x.played, x.you]));
      check('card: no posted / note / photo marks and no "Shared by" in the Feed', c.every((x) => x.marks === 0 && !x.shared));
      check('card: one tap target with a full label', /^You posted Catan, /.test(c[0].aria) && /^Dee posted Nertz, .*won by Dee, with your friend Zach\. Has a note and photo\. Open details$/.test(c[1].aria) && /You played\. Open details$/.test(c[2].aria) && await P.evaluate(() => [...document.querySelectorAll('.v30-fd-card')].every((k) => !k.querySelector('button, a, [role=button]'))), [c[0].aria, c[1].aria]);
      check('status line reads "Updated h:mm AM/PM"; Refresh is there', /^Updated \d{1,2}:\d{2} (AM|PM)$/.test(await P.textContent('.v30-fd-status')) && await P.isVisible('[data-fd="refresh"]'));
      const typo = await P.evaluate(() => {
        const b = document.querySelector('[data-fd="refresh"]');
        const t = (b && b.querySelector('span')) || b;
        const cs = t ? getComputedStyle(t) : {};
        const bcs = b ? getComputedStyle(b) : {};
        const r = b ? b.getBoundingClientRect() : {};
        return { size: cs.fontSize, weight: String(cs.fontWeight), family: cs.fontFamily, btnFamily: bcs.fontFamily, h: r.height, lh: cs.lineHeight };
      });
      check('Refresh label is computed 12px/600, height >= 44px, family still the .soc-refresh-btn stack', typo.size === '12px' && typo.weight === '600' && typo.h >= 43.5 && typo.family === typo.btnFamily && /apple-system|BlinkMacSystemFont|system-ui|sans-serif/i.test(typo.family), typo);
      // pages
      await P.click('[data-fd="more"]'); await L.sleep(700);
      c = await cards(P); const fc = await calls(P, 'list_feed_games'); const last = fc[fc.length - 1][1];
      check('Show more games: next 7 appended (17), cursor = last card (posted_at, id), end of list line', c.length === 17 && last.p_before_id === gid(7) && !!last.p_before_posted_at && /That\u2019s every posted game\./.test(await panelText(P)) && !(await P.$('[data-fd="more"]')), { n: c.length, last });
      // open: not played -> read-only detail; played -> own History entry
      await P.click(`.v30-fd-card[data-game-id="${gid(3)}"]`); await L.sleep(1200);
      const d1 = await P.evaluate(() => { const r = document.getElementById('v26-hist-sheet'); return r && !r.hidden ? { by: (r.querySelector('.v30-by') || {}).textContent || '', edit: !!r.querySelector('[data-v30-act="edit"]'), vis: !!r.querySelector('[data-v30="vis"]'), del: !!r.querySelector('.v26-hist-del') } : null; });
      check('card (not played) opens the read-only detail ("By Audrey", no edit, no Friends card, no delete)', opens[0] === gid(3) && d1 && /Audrey/.test(d1.by) && !d1.edit && !d1.vis && !d1.del, { opens, d1 });
      check('nav hidden under the detail sheet', await P.evaluate(() => getComputedStyle(document.querySelector('.bottom-nav')).visibility === 'hidden'));
      await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(300);
      const ownId = await P.evaluate((sid) => { const e = window.TallyItV26HistoryEngine.entries().find((x) => String(x.sharedGameId || '') === sid); return e ? e.id : null; }, gid(2));
      await P.click(`.v30-fd-card[data-game-id="${gid(2)}"]`); await L.sleep(1200);
      check('card you played (a friend recorded it) opens your own History entry', !!ownId && opens[1] === ownId && await P.evaluate(() => !document.getElementById('v26-hist-sheet').hidden), { ownId, opens });
      await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(300);
      await P.focus(`.v30-fd-card[data-game-id="${gid(4)}"]`); await P.keyboard.press('Enter'); await L.sleep(1000);
      check('keyboard: Enter on a card opens it', opens[2] === gid(4));
      await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(300);
      // refresh + auto-refresh
      const n0 = (await calls(P, 'list_feed_games')).length;
      await P.click('[data-fd="refresh"]'); await L.sleep(800);
      check('Refresh: page 1 reloaded (10 cards, cursor reset)', (await calls(P, 'list_feed_games')).length === n0 + 1 && (await cards(P)).length === 10 && !!(await P.$('[data-fd="more"]')));
      await P.evaluate(() => { window.TallyItV30Feed._state.at = Date.now() - 61000; }); await L.sleep(6500);
      check('auto-refresh once the data is 60s old (Feed on screen, page 1 only)', (await calls(P, 'list_feed_games')).length === n0 + 2);
      await P.evaluate(() => { window.TallyItV30Feed._state.at = Date.now() - 20000; }); await L.sleep(6000);
      check('no auto-refresh before 60s', (await calls(P, 'list_feed_games')).length === n0 + 2);
      // expired links are never reused
      await P.evaluate((p) => { window.TallyItV30._urls.set(p, { url: '/__v30photo/stale', expires_at: Date.now() - 1000 }); }, (await P.getAttribute('img.v30-fd-th', 'data-path')));
      await P.click('[data-fd="refresh"]'); await L.sleep(900);
      const sm = await calls(P, 'signMany');
      check('expired thumb link is not reused: a fresh batch signs it again', sm.length >= 2 && !(await cards(P)).some((x) => /stale/.test(x.th)), sm.length);
      // load-more error and retry
      await P.evaluate(() => sessionStorage.setItem('__v30_feed_more_fail', '1'));
      await P.click('[data-fd="more"]'); await L.sleep(700);
      check('load-more error: cards stay, "Could not load more games." with Retry', (await cards(P)).length === 10 && /Could not load more games\./.test(await panelText(P)) && await P.isVisible('.v30-fd-more-err [data-fd="more"]'));
      await P.evaluate(() => sessionStorage.removeItem('__v30_feed_more_fail'));
      await P.click('.v30-fd-more-err [data-fd="more"]'); await L.sleep(700);
      check('load-more Retry: next page arrives', (await cards(P)).length === 17);
      // refresh error with cards on screen
      await P.evaluate(() => sessionStorage.setItem('__v30_feed_fail', '1'));
      await P.click('[data-fd="refresh"]'); await L.sleep(700);
      check('refresh error: cards stay, error banner with Retry, status "Not updated"', (await cards(P)).length === 17 && /Could not load posted games\. Check your connection\./.test(await panelText(P)) && (await P.textContent('.v30-fd-status')) === 'Not updated');
      await P.evaluate(() => sessionStorage.removeItem('__v30_feed_fail'));
      await P.click('[data-fd="retry"]'); await L.sleep(700);
      check('Retry clears the error', !/Could not load/.test(await panelText(P)) && (await cards(P)).length === 10);
      // segments
      await P.click('#soc-tab-groups'); await L.sleep(200); s = await shape(P);
      check('Groups segment: only Groups shows', s.gr && !s.feed && !s.fr && s.active === 'soc-tab-groups', s);
      await P.click('#soc-tab-friends'); await L.sleep(200); s = await shape(P);
      check('Friends segment: profile card, Add a Friend, My Friends; F1 rows still open', s.fr && !s.feed && await P.isVisible('#view-social .soc-profile-card') && await P.isVisible('.v30-fopen'), s);
      await P.click('.v30-fopen[aria-label^="Open Audrey"]'); await L.sleep(1200);
      check('F1 sheet still opens from the Friends segment', await P.isVisible('#v30-fs')); await P.keyboard.press('Escape'); await L.sleep(300);
      await friends(P); s = await shape(P);
      check('leaving and coming back opens on Feed again', s.active === 'soc-tab-feed' && s.feed, s);
      // offline: last first page, Refresh and Show more disabled, thumbs as placeholders
      await ctx.setOffline(true); await L.sleep(500);
      const offTxt = await panelText(P); c = await cards(P);
      check('offline: banner "You\u2019re offline. Showing the games from h:mm.", cards stay, thumbs are placeholders', /You\u2019re offline\. Showing the games from \d{1,2}:\d{2} (AM|PM)\./.test(offTxt) && c.length === 10 && c[1].th === 'ph' && c[0].th === '', { offTxt: offTxt.slice(0, 200), th: c[0] && c[0].th });
      check('offline: Refresh and Show more are disabled', (await P.getAttribute('[data-fd="refresh"]', 'aria-disabled')) === 'true' && (await P.getAttribute('[data-fd="more"]', 'aria-disabled')) === 'true' && /^Last updated/.test(await P.textContent('.v30-fd-status')));
      const n1 = (await calls(P, 'list_feed_games')).length; await P.click('[data-fd="refresh"]', { force: true }); await L.sleep(300);
      check('offline: tapping Refresh does nothing', (await calls(P, 'list_feed_games')).length === n1);
      const cache = await P.evaluate(() => JSON.parse(localStorage.getItem('tt_v30_feed_cache') || 'null'));
      check('cache: last first page kept for this user (10 games, timestamp)', cache && cache.uid === ME && cache.games.length === 10 && cache.at > 0, cache && { uid: cache.uid, n: cache.games.length });
      await ctx.setOffline(false); await L.sleep(1500);
      check('back online: offline banner gone, page refreshed', !/You\u2019re offline/.test(await panelText(P)) && (await calls(P, 'list_feed_games')).length > n1);
      // layout on iPhone
      await P.evaluate(() => window.scrollTo(0, 0)); await L.sleep(200);
      const lay = await P.evaluate(() => ({ sw: document.documentElement.scrollWidth, vw: innerWidth, first: Math.round(document.querySelector('.v30-fd-card').getBoundingClientRect().top), seg: Math.round(document.querySelector('#soc-tab-feed').getBoundingClientRect().height) }));
      check('iPhone 402: no sideways scroll, segment >= 44px tall, first card on the first screen', lay.sw <= lay.vw && lay.seg >= 44 && lay.first < 600, lay);
      check('iPhone 402: every Feed control >= 44px', (await P.evaluate(audit, '#view-social')).length === 0, await P.evaluate(audit, '#view-social'));
      // own card opens your History entry; Unpost removes it from the Feed cache at once; a re-post returns on the next refresh
      const ownHid = await P.evaluate((sid) => { const e = window.TallyItV26HistoryEngine.entries().find((x) => String(x.sharedGameId || '') === sid); return e ? e.id : null; }, gid(21));
      await P.click(`.v30-fd-card[data-game-id="${gid(21)}"]`); await L.sleep(1200);
      const dOwn = await P.evaluate(() => { const r = document.getElementById('v26-hist-sheet'); return r && !r.hidden ? { edit: !!r.querySelector('[data-v30-act="edit"]'), vis: (r.querySelector('.v30-vbtn') || {}).textContent || '', posted: /Posted to friends/.test(r.innerText) } : null; });
      check('own card opens your History entry (Edit note, Unpost)', !!ownHid && opens[opens.length - 1] === ownHid && dOwn && dOwn.edit && /Unpost/.test(dOwn.vis) && dOwn.posted, { ownHid, opens, dOwn });
      await P.click('[data-v30-act="unpost"]'); await L.sleep(1200);
      await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(400);
      const afterUn = await cards(P);
      const cacheUn = await P.evaluate(() => JSON.parse(localStorage.getItem('tt_v30_feed_cache') || 'null'));
      check('Unpost removes the own card from the Feed and the cache immediately', !afterUn.some((x) => x.id === gid(21)) && afterUn.length === 9 && !(cacheUn && cacheUn.games.some((g) => g.game_id === gid(21) || g.id === gid(21))), { n: afterUn.length, cache: cacheUn && cacheUn.games.map((g) => g.game_id || g.id) });
      await P.click('#nav-history'); await L.sleep(800);
      await P.evaluate((sid) => window.TallyItV26History.open(sid), gid(21)); await L.sleep(1000);
      await P.click('[data-v30-act="post"]'); await L.sleep(1200);
      await P.evaluate(() => window.TallyItV26History.close()); await L.sleep(300);
      await friends(P); await L.sleep(400);
      check('re-post does not put the card back until Refresh', !(await cards(P)).some((x) => x.id === gid(21)));
      await P.click('[data-fd="refresh"]'); await L.sleep(900);
      const afterRe = await cards(P);
      check('Refresh after re-post brings the own card back at the top, still "You posted"', afterRe[0] && afterRe[0].id === gid(21) && afterRe[0].by === 'You posted just now' && afterRe.length === 10, afterRe[0]);
      // sign out clears the cache and restores the Friends tab
      await P.evaluate(() => window.__fireAuth('SIGNED_OUT', null)); await L.sleep(1500);
      s = await shape(P);
      check('sign-out: cache cleared, Feed removed, profile card back above Friends | Groups', await P.evaluate(() => localStorage.getItem('tt_v30_feed_cache') === null) && JSON.stringify(s.tabs) === '["Friends","Groups"]' && s.profBeforeTabs && !s.seg3, s);
      check('feed run: zero console / page errors', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 3. requests waiting: opens on Friends ----------
    {
      const data = T.feedSeed(); data.sdb.friendships.push({ id: 'f-dee', requester_id: DEE, addressee_id: ME, status: 'pending', created_at: T.iso(1), updated_at: T.iso(1) });
      const { ctx, P, errs } = await open(b, { data }); await friends(P);
      const s = await shape(P);
      check('requests waiting: Friends tab opens on the Friends segment; Incoming Requests first, then the profile card', s.active === 'soc-tab-friends' && s.fr && !s.feed && s.afterPending && await P.isVisible('#soc-pending-card') && JSON.stringify(s.tabs) === '["Feed","Friends","Groups"]', s);
      await P.click('#soc-tab-feed'); await L.sleep(500);
      check('requests waiting: Feed is one tap away', (await shape(P)).feed && (await cards(P)).length === 10);
      check('requests run: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    // ---------- 4. empty states, first-load error, batch helper ----------
    {
      const { ctx, P, errs } = await open(b, { data: T.feedSeed({ noFriends: true, noPosts: true }) }); await friends(P);
      const t = await panelText(P);
      check('empty, no friends and no own posts: "Posted games show up here" + Add a friend, no Refresh bar', /Posted games show up here/.test(t) && /Add a friend, or pick Log and post on a game of your own, and it appears in this list\./.test(t) && !(await P.$('[data-fd="refresh"]')), t);
      await P.click('[data-fd="add"]'); await L.sleep(400);
      check('Add a friend: Friends segment, focus in the add-friend field', (await shape(P)).active === 'soc-tab-friends' && await P.evaluate(() => document.activeElement && document.activeElement.id === 'soc-add-friend-input'));
      check('no-friends run: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { data: T.feedSeed({ noFriends: true }) }); await friends(P);
      const c = await cards(P);
      check('no friends, but an own post: the own card shows (not the empty state)', c.length === 1 && c[0].id === gid(21) && c[0].by === 'You posted 1h ago' && !/Posted games show up here/.test(await panelText(P)), c);
      check('no-friends with an own post: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    {
      // v30 rollback (is_mine missing): the server hides own posts again; the client must not invent "You posted"
      const { ctx, P, errs } = await open(b, { pre: () => sessionStorage.setItem('__v30_feed_rollback', '1') }); await friends(P);
      const c = await cards(P);
      const has = await P.evaluate(() => { const g = (window.TallyItV30Feed._state.games || []); return { keys: g[0] ? Object.prototype.hasOwnProperty.call(g[0], 'is_mine') : null, anyMine: g.some((x) => x.is_mine === true), n: g.length }; });
      check('rollback (is_mine missing): own post hidden, no "You posted", first card is Dee, page of 10', !c.some((x) => x.id === gid(21)) && !c.some((x) => /You posted/.test(x.by)) && c[0].id === gid(16) && c[0].by === 'Deeposted 2h ago \u00b7 with Zach' && c.length === 10 && has.keys === false && has.anyMine === false, { ids: c.map((x) => x.id), by: c.map((x) => x.by), has });
      check('rollback run: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { data: T.feedSeed({ noPosts: true }) }); await friends(P);
      const t = await panelText(P);
      check('empty, friends but no posts: "No posted games yet" + Start a game', /No posted games yet/.test(t) && /When you or a friend pick Log and post, the game shows up here, newest first\./.test(t) && await P.isVisible('[data-fd="start"]'), t);
      await P.click('[data-fd="start"]'); await L.sleep(500);
      check('Start a game: Play opens', await P.evaluate(() => document.getElementById('view-new').classList.contains('active')));
      check('no-posts run: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { pre: () => sessionStorage.setItem('__v30_feed_okfalse', '1') }); await friends(P);
      check('first-load error: "Could not load posted games. Check your connection." + Retry, no cards', /Could not load posted games\. Check your connection\./.test(await panelText(P)) && (await cards(P)).length === 0 && await P.isVisible('[data-fd="retry"]'));
      await P.evaluate(() => sessionStorage.removeItem('__v30_feed_okfalse')); await P.click('[data-fd="retry"]'); await L.sleep(900);
      check('first-load Retry: cards load', (await cards(P)).length === 10);
      // SocialAPI.getGamePhotoUrls (backend helper) is used when present
      // backend helpers (c364e1f shapes, unchanged at 2f385b4): listFeedGames(cursor, limit) and getGamePhotoUrls(paths, ttl) -> {ok, urls:{path:url}, failed[], expires_at}
      await P.evaluate((bad) => {
        window.__batch = []; window.__lf = [];
        window.SocialAPI.getGamePhotoUrls = async (paths, ttl) => { window.__batch.push([paths.length, ttl]); const urls = {}, failed = []; paths.forEach((p) => { if (p.startsWith(bad)) failed.push(p); else urls[p] = '/__v30photo/batch-' + encodeURIComponent(p); }); return { ok: true, urls, failed, expires_in: ttl, expires_at: Date.now() + ttl * 1000 }; };
        window.SocialAPI.listFeedGames = async (cursor, limit) => { window.__lf.push([cursor, limit]); const { data, error } = await window.sb.rpc('list_feed_games', { p_before_posted_at: cursor ? cursor.posted_at : null, p_before_id: cursor ? cursor.id : null, p_limit: limit || 10 }); if (error) return { ok: false, error: error.message, retry: true }; return data && data.ok ? { ok: true, games: data.games, next_cursor: data.next_cursor } : { ok: false, error: 'x', retry: true }; };
        window.TallyItV30._urls.clear();
      }, gid(17));
      await P.click('[data-fd="refresh"]'); await L.sleep(900);
      const cb = await cards(P);
      check('SocialAPI.listFeedGames(cursor, 10) is used when present', JSON.stringify(await P.evaluate(() => window.__lf)) === '[[null,10]]', await P.evaluate(() => window.__lf));
      check('SocialAPI.getGamePhotoUrls: one batch per page (ttl 600); a failed path shows the camera placeholder', JSON.stringify(await P.evaluate(() => window.__batch)) === '[[3,600]]' && cb[1].th.startsWith('img:/__v30photo/batch-') && cb[2].th === 'ph', { b: await P.evaluate(() => window.__batch), th: cb.slice(0, 4).map((x) => x.th) });
      await P.evaluate(() => { window.SocialAPI.listFeedGames = async () => ({ ok: false, error: 'not_signed_in', terminal: true }); });
      await P.click('[data-fd="refresh"]'); await L.sleep(700);
      check('listFeedGames terminal -> error state (cards stay, banner, Retry)', /Could not load posted games/.test(await panelText(P)) && (await cards(P)).length === 10);
      await P.evaluate(() => { window.SocialAPI.listFeedGames = async () => ({ ok: false, unavailable: true }); });
      await P.click('[data-fd="retry"]'); await L.sleep(700);
      const su = await shape(P);
      check('listFeedGames unavailable -> Feed segment removed, Friends tab as today', JSON.stringify(su.tabs) === '["Friends","Groups"]' && su.profBeforeTabs && su.fr, su);
      check('error run: no errors', errs.length === 0, errs);
      await ctx.close();
    }
    {
      const { ctx, P, errs } = await open(b, { pre: () => { window.__slow = 1; } });
      await P.evaluate(() => { const st = window.TallyItV30Feed._state; st.games = []; st.at = 0; st.st = 'loading'; });
      await friends(P); await P.evaluate(() => { const st = window.TallyItV30Feed._state; st.games = []; st.st = 'loading'; }); await P.evaluate(() => window.TallyItV30Feed.sync());
      check('loading state: "Loading posted games\u2026" banner + 3 static skeleton cards, aria-busy', /Loading posted games/.test(await panelText(P)) && await P.evaluate(() => document.querySelectorAll('#soc-panel-feed .v30-fd-sk').length === 3 && document.getElementById('soc-panel-feed').getAttribute('aria-busy') === 'true'));
      await P.evaluate(() => { window.TallyItV30Feed._state.st = 'idle'; }); await ctx.close();
      check('loading run: no errors', errs.length === 0, errs);
    }
    // ---------- 5. desktop / iPad: one 560px column ----------
    for (const vp of [{ n: 'desktop 1440', w: 1440, h: 900, s: 1, m: false }, { n: 'iPad portrait', w: 820, h: 1180, s: 2, m: true }]) {
      const { ctx, P, errs } = await open(b, { vp }); await friends(P);
      const g = await P.evaluate(() => { const p = document.getElementById('soc-panel-feed').getBoundingClientRect(), c = document.querySelector('.v30-fd-card').getBoundingClientRect(), t = document.querySelector('#view-social .soc-tabs').getBoundingClientRect();
        return { pw: Math.round(p.width), cw: Math.round(c.width), centre: Math.round(p.left + p.width / 2), tcentre: Math.round(t.left + t.width / 2), cols: new Set([...document.querySelectorAll('.v30-fd-card')].map((k) => Math.round(k.getBoundingClientRect().left))).size, sw: document.documentElement.scrollWidth, vw: innerWidth }; });
      check(vp.n + ': one 560px column centred under the control, no sideways scroll', g.pw <= 560 && g.cw <= 560 && g.cols === 1 && Math.abs(g.centre - g.tcentre) <= 2 && g.sw <= g.vw, g);
      check(vp.n + ': no errors', errs.length === 0, errs);
      await ctx.close();
    }
  } catch (e) { check('suite crashed', false, String(e && e.stack || e)); }
  await b.close(); srv.close();
  console.log(results.join('\n')); console.log(failed ? failed + ' FAILED' : 'ALL PASSED (' + results.length + ' checks)');
  process.exit(failed ? 1 : 0);
})();
