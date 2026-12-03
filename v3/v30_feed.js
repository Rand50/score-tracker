/* TallyIt v30 - Friends Feed (UI, option 3: "Feed inside the Friends tab", Rand 2026-12-01). window.TallyItV30Feed
   - The Friends tab gets a Feed | Friends | Groups segmented control (the existing Friends | Groups control plus one segment).
     The profile card moves under the Friends segment, after Incoming Requests. With friend requests pending the tab opens
     on Friends, otherwise on Feed.
   - Feed: posted games a friend recorded or played in, plus the viewer's own posted games (is_mine). Newest post first.
     History card + poster line ("Dee posted Sunday, 8:15 PM \u00b7 with Zach" when the poster is not a friend; own cards
     say "You posted" in place of the name). 2-line note excerpt, 64px thumb, "You played in this game" (not on your own posts).
     One 560px column, Refresh, auto-refresh when older than 60s, Show more games (10 per page), loading / two empty / error /
     load-more error / offline (last first page, cleared on sign-out, account switch or after 24h) / end of list.
     A card opens the read-only detail, or your own History entry when you played.
   Gating: needs TallyItV30 live (v30_notes.js) AND list_feed_games. When either is missing nothing is added and the Friends
   tab is what it is today. Backend (v30.1 STM-40, backend/v30-1-feed-own-posts @ 3c88a3a / e37625e): SocialAPI.listFeedGames(cursor, limit) ->
   {ok, games, next_cursor} | {ok:false, unavailable} (-> hide the Feed) | {ok:false, retry} (-> error, or offline when there is
   no network) | {ok:false, terminal} (-> error); SocialAPI.getGamePhotoUrls(paths, ttl) -> {ok, urls:{path:url}, failed[], expires_at},
   one batch per page, failed paths show the camera placeholder. Without those helpers (main) the same calls run inline. */
(function (global) {
  'use strict';
  const PAGE = 10, STALE_MS = 60000, CACHE_MS = 24 * 3600e3, CKEY = 'tt_v30_feed_cache', URL_TTL = 600;

  // ---------------- pure helpers (Node tests: v3/tests/v30_feed_tests.js) ----------------
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function clock(d) { let h = d.getHours(); const m = d.getMinutes(), ap = h < 12 ? 'AM' : 'PM'; h = h % 12 || 12; return h + ':' + String(m).padStart(2, '0') + ' ' + ap; }
  const dayStart = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  // "just now", "12m ago", "2h ago" (same day), "Yesterday, 9:14 PM", "Sunday, 6:40 PM" (last 6 days), "Nov 3, 6:40 PM", "Nov 3, 2025"
  function postedLabel(iso, now) {
    const d = new Date(iso); if (!iso || isNaN(d.getTime())) return '';
    const n = new Date(now == null ? Date.now() : now), diff = n.getTime() - d.getTime();
    const days = Math.round((dayStart(n) - dayStart(d)) / 864e5);
    if (days <= 0) { if (diff < 60e3) return 'just now'; if (diff < 3600e3) return Math.floor(diff / 60e3) + 'm ago'; return Math.floor(diff / 3600e3) + 'h ago'; }
    if (days === 1) return 'Yesterday, ' + clock(d);
    if (days < 7) return DAYS[d.getDay()] + ', ' + clock(d);
    if (d.getFullYear() === n.getFullYear()) return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + clock(d);
    return MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  }
  // raw rpc answer -> the listFeedGames shape (same mapping as SocialAPI.listFeedGames on the backend branch)
  function feedResult(r) {
    if (!r) return { ok: false, error: 'offline', retry: true };
    const e = r.error;
    if (e) { const code = String(e.code || '').toUpperCase(), msg = String(e.message || '').toLowerCase(); if (code === 'PGRST202' || code === '42883' || msg.includes('could not find the function')) return { ok: false, unavailable: true }; return { ok: false, error: e.message || 'error', retry: true }; }
    const d = r.data;
    if (d && d.ok === true) return { ok: true, games: Array.isArray(d.games) ? d.games : [], next_cursor: d.next_cursor || null };
    const er = (d && d.error) || 'error';
    return er === 'not_signed_in' || er === 'invalid_input' ? { ok: false, error: er, terminal: true } : { ok: false, error: er, retry: true };
  }
  // probe: true = the Feed exists (even if this answer is an error), false = unavailable (hide it), null = unknown (network): ask later
  function feedProbe(x) { if (!x) return null; if (x.ok) return true; if (x.unavailable) return false; if (x.terminal) return true; return null; }
  // getGamePhotoUrls / createSignedUrls answers -> [{ path, url, expires_at }]
  function normUrls(r, now) {
    now = now == null ? Date.now() : now; if (!r || r.ok === false) return [];
    const def = now + URL_TTL * 1000;
    let items = Array.isArray(r) ? r : Array.isArray(r.urls) ? r.urls : Array.isArray(r.data) ? r.data : null;
    if (!items && r.urls && typeof r.urls === 'object') items = Object.keys(r.urls).map((k) => Object.assign({ path: k, expires_at: r.expires_at }, typeof r.urls[k] === 'string' ? { url: r.urls[k] } : r.urls[k]));
    return (items || []).map((x) => x && { path: x.path, url: x.url || x.signedUrl || x.signedURL, expires_at: Number(x.expires_at) || def, error: x.error })
      .filter((x) => x && x.path && x.url && !x.error).map((x) => ({ path: x.path, url: x.url, expires_at: x.expires_at }));
  }
  // append a page, dropping games already shown (a re-posted game moves to the top and must not show twice)
  function mergeGames(have, more) { const seen = new Set((have || []).map((g) => String(g.game_id))); return (have || []).concat((more || []).filter((g) => g && !seen.has(String(g.game_id)) && seen.add(String(g.game_id)))); }
  function cacheOk(c, uid, now) { return !!(c && uid && c.uid === uid && Array.isArray(c.games) && Number(c.at) > 0 && (now == null ? Date.now() : now) - c.at < CACHE_MS); }
  function excerpt(x) { const t = String(x.note_excerpt || '').trim(); if (!t) return ''; return x.note_truncated && !/[.\u2026]$/.test(t) ? t + '\u2026' : t; }
  // ONE place for the own-post flag (Backend 3c88a3a): list_feed_games items always include is_mine (JSON boolean) while v30.1 is live.
  // true = the viewer recorded the game; then recorder_is_friend is false and via_friend_name is null. A MISSING is_mine is false
  // (rollback to v30: the key is gone and own posts are hidden by the server). Do not infer from created_by. Change only this if renamed.
  function isMine(x) { return !!(x && x.is_mine === true); }
  // attribution in place of the friend/poster name ("You posted" is quiet; a friend's name is the bold name)
  function posterWho(x) { return isMine(x) ? 'You posted' : ((x && x.recorder_name) || 'A friend'); }
  function posterVia(x) { return isMine(x) ? '' : (x && x.recorder_is_friend === false && x.via_friend_name ? String(x.via_friend_name) : ''); }
  const PURE = { postedLabel, feedResult, feedProbe, normUrls, mergeGames, cacheOk, excerpt, isMine, posterWho, posterVia, PAGE, STALE_MS, CACHE_MS, CKEY };
  if (typeof module !== 'undefined' && module.exports) module.exports = PURE;
  const doc = global.document;
  if (!doc || !doc.createElement) return;

  // ---------------- small utils ----------------
  const $ = (s, r) => (r || doc).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || doc).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const V = () => global.TallyItV30 || null;
  const DET = () => global.TallyItV26History || null;
  const LIST = () => global.TallyItV27HistoryList || null;
  const ENG = () => global.TallyItV26HistoryEngine || null;
  const user = () => { const v = V(); try { return (v && v._user && v._user()) || null; } catch (_) { return null; } };
  const online = () => global.navigator ? global.navigator.onLine !== false : true;
  const S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';
  const P = {
    refresh: '<path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>',
    cam: '<path d="M4 8h3l2-2.5h6L17 8h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    off: '<path d="M2.5 9.5a14 14 0 0 1 4-2.4M21.5 9.5a14 14 0 0 0-9.5-3.9"/><path d="M5.8 13a9 9 0 0 1 3-1.8M18.2 13a9 9 0 0 0-3.4-2"/><path d="M9 16.2a4.5 4.5 0 0 1 6 0"/><path d="M12 19.5h.01"/><path d="M3 3l18 18"/>'
  };

  // ---------------- state ----------------
  let FA = null, FAuid = null, probing = null;            // list_feed_games available for this user
  const F = { uid: null, games: [], cursor: null, at: 0, pages: 0, st: 'idle', err: false, moreErr: false, fromCache: false };
  let touched = false, timer = null, origSwitch = null;
  const cache = {
    read() { try { return JSON.parse(global.localStorage.getItem(CKEY) || 'null'); } catch (_) { return null; } },
    write() { try { global.localStorage.setItem(CKEY, JSON.stringify({ uid: F.uid, at: F.at, games: F.games.slice(0, PAGE), cursor: F.pages > 1 ? null : F.cursor })); } catch (_) {} },
    clear() { try { global.localStorage.removeItem(CKEY); } catch (_) {} }
  };
  function resetFor(uid) { F.uid = uid; F.games = []; F.cursor = null; F.at = 0; F.pages = 0; F.st = 'idle'; F.err = false; F.moreErr = false; F.fromCache = false; }
  // live: v30 on + feed RPC present. offline: no network, but a cached first page for this user (< 24h)
  function mode() {
    const u = user(); if (!u) return null;
    const v = V();
    if (v && v.isOn && v.isOn() && FA === true && FAuid === u.id) return online() ? 'live' : 'offline';
    if (!online() && cacheOk(cache.read(), u.id)) return 'offline';
    return null;
  }
  function guardUser() {
    const u = user();
    if (!u) { cache.clear(); if (F.uid) resetFor(null); FA = null; FAuid = null; return null; }
    if (F.uid !== u.id) { const c = cache.read(); if (c && c.uid !== u.id) cache.clear(); resetFor(u.id); }
    return u;
  }

  // ---------------- backend ----------------
  async function callFeed(before) {
    const A = global.SocialAPI;
    if (A && typeof A.listFeedGames === 'function') { try { return (await A.listFeedGames(before || null, PAGE)) || { ok: false, error: 'empty', retry: true }; } catch (_) { return { ok: false, error: 'offline', retry: true }; } }
    const v = V(), c = v && v._client && v._client();
    if (!c || typeof c.rpc !== 'function') return { ok: false, error: 'offline', retry: true };
    try { return feedResult(await c.rpc('list_feed_games', { p_before_posted_at: before ? before.posted_at : null, p_before_id: before ? before.id : null, p_limit: PAGE })); }
    catch (e) { return { ok: false, error: (e && e.message) || 'offline', retry: true }; }
  }
  function adoptFirst(data) {
    FAILED.clear();
    F.games = mergeGames([], data.games || []); F.cursor = data.next_cursor || null; F.at = Date.now(); F.pages = 1; F.err = false; F.moreErr = false; F.fromCache = false; cache.write();
  }
  function setFA(v, uid) { const before = mode(); FA = v; FAuid = uid; if (before !== mode()) sync(); }
  function probeFeed() {
    const u = guardUser(), v = V();
    if (!u || !v || !v.isOn || !v.isOn()) { setFA(null, null); return Promise.resolve(false); }
    if (FAuid === u.id && FA !== null) return Promise.resolve(FA);
    if (probing) return probing;
    probing = (async () => {
      const r = await callFeed(null); probing = null;
      let a = feedProbe(r);
      if (a === null && !online()) { if (mode() === 'offline') sync(); return false; } // no network: offline state from the cache, ask again later
      if (a === null) a = true; // retry while online: v30 is live, so show the Feed with its error state (Retry asks again)
      if (r.ok) adoptFirst(r); else { F.err = true; F.at = 0; } // terminal / retry: the error state
      setFA(a, u.id); if (a) { render(); loadThumbs(); }
      return a;
    })();
    return probing;
  }
  async function refresh() {
    if (!guardUser() || F.st === 'loading' || F.st === 'more') return;
    if (!online()) { render(); return; }
    F.st = 'loading'; render();
    const r = await callFeed(null);
    F.st = 'idle';
    if (r.unavailable) { setFA(false, F.uid); return; }
    if (r.ok) adoptFirst(r); else if (!online()) { /* retry while the network is gone: the offline state keeps the last page */ } else F.err = true;
    render(); loadThumbs();
  }
  async function loadMore() {
    if (!F.cursor || F.st !== 'idle' || !online()) return;
    F.st = 'more'; F.moreErr = false; render();
    const r = await callFeed(F.cursor);
    F.st = 'idle';
    if (r.unavailable) { setFA(false, F.uid); return; }
    if (r.ok) { F.games = mergeGames(F.games, r.games || []); F.cursor = r.next_cursor || null; F.pages++; }
    else F.moreErr = true;
    render(); loadThumbs();
  }
  // thumbs: one batch per render for the paths without a fresh link; links are never used past expires_at
  let thumbBusy = false; const FAILED = new Set(); // paths the server would not sign: camera placeholder
  async function loadThumbs() {
    const v = V(); if (!v || !v._urls || !online() || thumbBusy) { applyThumbs(); return; }
    const fresh = (p) => v.pure.urlFresh(v._urls.get(p));
    const need = Array.from(new Set(F.games.map((g) => g.thumb_path).filter(Boolean))).filter((p) => !fresh(p) && !FAILED.has(p));
    if (!need.length) { applyThumbs(); return; }
    thumbBusy = true; let items = [];
    try {
      const A = global.SocialAPI;
      let ok = false;
      if (A && typeof A.getGamePhotoUrls === 'function') { const r = await A.getGamePhotoUrls(need, URL_TTL); ok = !!(r && r.ok); items = normUrls(r); }
      else { const c = v._client(); const r = await c.storage.from('game-photos').createSignedUrls(need, URL_TTL); ok = !!(r && !r.error); items = normUrls(r && !r.error ? r.data : null); }
      if (ok) { const got = new Set(items.map((x) => x.path)); need.forEach((p) => { if (!got.has(p)) FAILED.add(p); }); } // whole-call failure: try again next page
    } catch (_) { items = []; }
    thumbBusy = false;
    items.forEach((x) => v._urls.set(x.path, { url: x.url, expires_at: x.expires_at }));
    if (FAILED.size) render(); else applyThumbs();
  }
  function applyThumbs() {
    const v = V(), panel = doc.getElementById('soc-panel-feed'); if (!panel) return;
    $$('img.v30-fd-th[data-path]', panel).forEach((img) => {
      const hit = v && v._urls && v._urls.get(img.getAttribute('data-path'));
      if (hit && v.pure.urlFresh(hit)) { if (img.getAttribute('src') !== hit.url) img.setAttribute('src', hit.url); }
    });
  }

  // ---------------- DOM: segment, panel, profile card ----------------
  function friendsCount() { const n = parseInt(((doc.getElementById('soc-friends-count') || {}).textContent || '0'), 10); return Math.max(isNaN(n) ? 0 : n, $$('#soc-friends-list > .soc-row').length); }
  function pendingShown() { const p = doc.getElementById('soc-pending-card'); return !!(p && !p.hidden && !p.classList.contains('hidden')); }
  function socialActive() { const v = doc.getElementById('view-social'); return !!(v && v.classList.contains('active')); }
  function feedSelected() { const t = doc.getElementById('soc-tab-feed'); return !!(t && t.classList.contains('active')); }
  function ensureDom() {
    const tabs = $('#view-social .soc-tabs'), pf = doc.getElementById('soc-panel-friends'); if (!tabs || !pf) return false;
    if (!doc.getElementById('soc-tab-feed')) {
      tabs.classList.add('v30-seg3');
      tabs.insertAdjacentHTML('afterbegin', '<button type="button" class="soc-tab" id="soc-tab-feed" role="tab" aria-selected="false" aria-controls="soc-panel-feed"><span>Feed</span></button>');
      pf.insertAdjacentHTML('beforebegin', '<div id="soc-panel-feed" class="v30-fd hidden" hidden role="tabpanel" aria-labelledby="soc-tab-feed"></div>');
      const prof = $('#view-social .soc-profile-card'), pend = doc.getElementById('soc-pending-card');
      if (prof) { prof.classList.add('v30-fd-moved'); if (pend && pend.parentNode === pf) pend.after(prof); else pf.prepend(prof); }
      // first time this view shows the segment: pick the opening segment (requests waiting -> Friends, else Feed)
      if (!touched) pickOpening();
    }
    return true;
  }
  function teardown() {
    const t = doc.getElementById('soc-tab-feed'); if (!t) return;
    const wasFeed = feedSelected();
    t.remove(); const p = doc.getElementById('soc-panel-feed'); if (p) p.remove();
    const tabs = $('#view-social .soc-tabs'); if (tabs) tabs.classList.remove('v30-seg3');
    const prof = $('.soc-profile-card.v30-fd-moved'); if (prof && tabs) { prof.classList.remove('v30-fd-moved'); tabs.before(prof); }
    if (wasFeed && origSwitch) origSwitch('friends');
    stopTimer();
  }
  function sync() {
    guardUser();
    const m = mode();
    if (!m) { teardown(); return; }
    if (m === 'offline' && !F.games.length) { const c = cache.read(); if (cacheOk(c, F.uid)) { F.games = c.games; F.cursor = c.cursor; F.at = c.at; F.pages = 1; F.fromCache = true; } }
    if (!ensureDom()) return;
    render();
  }
  function select(seg) {
    const tabs = $('#view-social .soc-tabs'); if (!tabs) return;
    const isFeed = seg === 'feed';
    if (!isFeed) { if (origSwitch) origSwitch(seg); }
    else {
      $$('.soc-tab', tabs).forEach((b) => { const on = b.id === 'soc-tab-feed'; b.classList.toggle('active', on); b.setAttribute('aria-selected', String(on)); });
      ['soc-panel-friends', 'soc-panel-groups'].forEach((id) => { const p = doc.getElementById(id); if (p) { p.classList.add('hidden'); p.hidden = true; } });
    }
    const ft = doc.getElementById('soc-tab-feed'), fp = doc.getElementById('soc-panel-feed');
    if (ft && !isFeed) { ft.classList.remove('active'); ft.setAttribute('aria-selected', 'false'); }
    if (fp) { fp.classList.toggle('hidden', !isFeed); fp.hidden = !isFeed; }
    if (isFeed) onFeedShown(); else stopTimer();
  }
  function pickOpening() { if (!doc.getElementById('soc-tab-feed')) return; select(pendingShown() ? 'friends' : 'feed'); }
  function onFeedShown() {
    if (mode() === 'live' && F.st === 'idle' && (!F.at || Date.now() - F.at >= STALE_MS)) refresh(); else { render(); loadThumbs(); }
    startTimer();
  }
  // auto-refresh: while the Feed is on screen and only the first page is loaded, every time the data is 60s old
  function startTimer() {
    if (timer) return;
    timer = global.setInterval(() => {
      if (!feedSelected() || !socialActive() || doc.visibilityState === 'hidden') return;
      if (mode() === 'live' && F.st === 'idle' && F.pages <= 1 && Date.now() - F.at >= STALE_MS) refresh();
    }, 5000);
  }
  function stopTimer() { if (timer) { global.clearInterval(timer); timer = null; } }

  // ---------------- render ----------------
  function cardsHtml(games, offline) {
    const L = LIST(), v = V(); if (!L || !L._cardHtml || !v) return '';
    const now = Date.now();
    return games.map((x) => {
      const rec = v.pure.recordFromSummary(x); rec.createdBy = null; // the poster line names the poster; no "Shared by" footer
      const html = v._cardNoMarks(() => L._cardHtml(rec, now));
      return html.replace('<article class="v27-hl-card"', '<article class="v27-hl-card v30-fd-card" data-fd-played="' + (x.i_played ? '1' : '') + '" data-fd-mine="' + (isMine(x) ? '1' : '') + '"');
    }).join('');
  }
  function decorateCards(list, games, offline) {
    const v = V();
    $$('.v30-fd-card', list).forEach((c, i) => {
      const x = games[i]; if (!x) return;
      const via = posterVia(x), when = postedLabel(x.posted_at), mine = isMine(x), by = posterWho(x);
      c.insertAdjacentHTML('afterbegin', mine
        ? '<p class="v30-fd-by v30-fd-by-mine"><span class="v30-fd-mine">You posted</span> <span>' + esc(when) + '</span></p>'
        : '<p class="v30-fd-by"><b>' + esc(by) + '</b><span>posted ' + esc(when) + (via ? ' \u00b7 with ' + esc(via) : '') + '</span></p>');
      // the viewer's own row: a muted "you" after the name
      const meNames = (x.players || []).filter((p) => p.is_me).map((p) => String(p.display_name || ''));
      if (meNames.length) $$('.v27-hl-pname', c).forEach((n) => { if (meNames.includes(n.textContent.trim()) && !n.querySelector('.v30-fd-you')) n.insertAdjacentHTML('beforeend', '<span class="v30-fd-you">you</span>'); });
      const note = excerpt(x), th = x.thumb_path || '';
      if (note || th) {
        const hit = th && v && v._urls ? v._urls.get(th) : null, url = hit && v.pure.urlFresh(hit) ? hit.url : '';
        const thumb = !th ? '' : (offline || FAILED.has(th)) ? '<span class="v30-fd-th ph" role="img" aria-label="Photo not loaded"><svg class="v30-fd-ic" ' + S + '>' + P.cam + '</svg></span>'
          : '<img class="v30-fd-th" alt="" width="64" height="64" decoding="async" data-path="' + esc(th) + '"' + (url ? ' src="' + esc(url) + '"' : '') + '>';
        const row = '<div class="v30-fd-note">' + (note ? '<p class="v30-fd-txt">' + esc(note) + '</p>' : '') + thumb + '</div>';
        const anchor = $('.v27-hl-more', c) || $('.v27-hl-sts', c) || $('.v27-hl-hd', c); anchor.insertAdjacentHTML('afterend', row);
      }
      if (x.i_played && !mine) c.insertAdjacentHTML('beforeend', '<div class="v27-hl-ft v30-fd-ft">You played in this game</div>');
      const core = (c.getAttribute('aria-label') || '').replace(/\s*Open details$/, '');
      const has = note && th ? 'Has a note and photo. ' : note ? 'Has a note. ' : th ? 'Has a photo. ' : '';
      c.setAttribute('aria-label', (mine ? 'You posted ' : by + ' posted ') + core.replace(/\.$/, '') + (via ? ', with your friend ' + via : '') + '. ' + has + (x.i_played && !mine ? 'You played. ' : '') + 'Open details');
    });
  }
  const skel = (n) => Array.from({ length: n }, () => '<article class="v27-hl-card v30-fd-sk" data-game="other" aria-hidden="true"><div class="r1"><i class="art"></i><div class="nm"><i class="a"></i><i class="b"></i></div><i class="d"></i></div><i class="l" style="width:70%"></i><i class="l" style="width:62%"></i><i class="l" style="width:48%"></i></article>').join('');
  function render() {
    const panel = doc.getElementById('soc-panel-feed'); if (!panel) return;
    const m = mode(), off = m === 'offline', loading = F.st === 'loading';
    const at = F.at ? clock(new Date(F.at)) : '';
    const keepEl = doc.activeElement && panel.contains(doc.activeElement) ? doc.activeElement : null;
    const keep = keepEl ? (keepEl.getAttribute('data-game-id') || keepEl.getAttribute('data-fd') || '') : '';
    const noFriends = !F.games.length && !loading && !F.err && friendsCount() === 0;
    let h = '';
    if (!noFriends) {
      const status = loading ? 'Updating\u2026' : off ? (at ? 'Last updated ' + at : 'Offline') : F.err ? 'Not updated' : at ? 'Updated ' + at : '';
      h += '<div class="v30-fd-bar"><p class="v30-fd-status" role="status">' + esc(status) + '</p><button type="button" class="soc-refresh-btn v30-fd-refresh' + (loading ? ' is-loading' : '') + '" data-fd="refresh" aria-label="Refresh feed"' +
        (off ? ' aria-disabled="true"' : '') + (loading ? ' aria-busy="true"' : '') + '><svg ' + S + '>' + P.refresh + '</svg><span>Refresh</span></button></div>';
    }
    if (!F.games.length) {
      if (loading || (F.st === 'idle' && !F.at && !F.err && m === 'live')) h += '<div class="soc-state-banner is-loading" role="status" aria-live="polite"><span>Loading posted games\u2026</span></div><div class="v30-fd-cards" aria-busy="true">' + skel(3) + '</div>';
      else if (F.err) h += '<div class="soc-state-banner is-error" role="alert"><span>Could not load posted games. Check your connection.</span><button type="button" class="soc-state-retry" data-fd="retry">Retry</button></div>';
      else if (off) h += '<div class="soc-state-banner is-offline" role="status"><span><svg class="v30-fd-ic" ' + S + '>' + P.off + '</svg>You\u2019re offline. Posted games show when you reconnect.</span></div>';
      else if (noFriends) h += '<div class="v30-fd-empty"><h3>Posted games show up here</h3><p>Add a friend, or pick Log and post on a game of your own, and it appears in this list.</p><button type="button" class="v30-fd-act" data-fd="add">Add a friend</button></div>';
      else h += '<div class="v30-fd-empty"><h3>No posted games yet</h3><p>When you or a friend pick Log and post, the game shows up here, newest first.</p><button type="button" class="v30-fd-act quiet" data-fd="start">Start a game</button></div>';
    } else {
      if (off) h += '<div class="soc-state-banner is-offline" role="status"><span><svg class="v30-fd-ic" ' + S + '>' + P.off + '</svg>You\u2019re offline. Showing the games from ' + esc(at) + '.</span></div>';
      else if (F.err) h += '<div class="soc-state-banner is-error" role="alert"><span>Could not load posted games. Check your connection.</span><button type="button" class="soc-state-retry" data-fd="retry">Retry</button></div>';
      h += '<div class="v30-fd-cards">' + cardsHtml(F.games, off) + '</div>';
      if (F.cursor) {
        if (F.moreErr) h += '<div class="soc-state-banner is-error v30-fd-more-err" role="alert"><span>Could not load more games.</span><button type="button" class="soc-state-retry" data-fd="more">Retry</button></div>';
        else h += '<button type="button" class="v30-fd-more" data-fd="more"' + (F.st === 'more' ? ' aria-busy="true" aria-disabled="true"' : off ? ' aria-disabled="true"' : '') + '>' + (F.st === 'more' ? 'Loading\u2026' : 'Show more games') + '</button>';
      } else h += '<p class="v30-fd-end">That\u2019s every posted game.</p>';
    }
    panel.setAttribute('aria-busy', loading ? 'true' : 'false');
    panel.innerHTML = h;
    const list = $('.v30-fd-cards', panel); if (list && F.games.length) decorateCards(list, F.games, off);
    if (keep) { const t = $('[data-game-id="' + keep + '"]', panel) || $('[data-fd="' + keep + '"]', panel); if (t) { try { t.focus({ preventScroll: true }); } catch (_) {} } }
  }

  // ---------------- events ----------------
  // Unpost (togglePosted / set_game_posted) drops the viewer's own card from the Feed cache immediately. Re-posting is picked up on the next refresh.
  function dropOwn(sid) {
    const id = String(sid || ''); if (!id) return;
    const match = (g) => String((g && (g.game_id || g.id)) || '') === id;
    let changed = false;
    if (F.games.some(match)) { F.games = F.games.filter((g) => !match(g)); cache.write(); changed = true; }
    else {
      const c = cache.read();
      if (c && Array.isArray(c.games) && c.games.some(match)) { c.games = c.games.filter((g) => !match(g)); try { global.localStorage.setItem(CKEY, JSON.stringify(c)); } catch (_) {} changed = true; }
    }
    if (changed) render();
  }
  function openCard(card) {
    const id = card.getAttribute('data-game-id'); const D = DET(); if (!id || !D || !D.open) return;
    let target = id;
    if (card.getAttribute('data-fd-mine') === '1' || card.getAttribute('data-fd-played') === '1') { // your History entry when you posted it or played
      const E = ENG(); try { const e = (E && E.entries ? E.entries() : []).find((x) => String(x.sharedGameId || '') === id || String(x.id) === id); if (e) target = e.id; } catch (_) {}
    }
    D.open(target, { returnFocus: card });
  }
  function onClick(e) {
    const t = e.target.closest && e.target.closest('#soc-tab-feed, #soc-tab-friends, #soc-tab-groups');
    if (t) { touched = true; if (t.id === 'soc-tab-feed') { e.preventDefault(); select('feed'); } return; }
    const panel = doc.getElementById('soc-panel-feed'); if (!panel || !panel.contains(e.target)) return;
    const a = e.target.closest('[data-fd]');
    if (a) {
      if (a.getAttribute('aria-disabled') === 'true') return;
      const k = a.getAttribute('data-fd');
      if (k === 'refresh' || k === 'retry') { F.err = false; refresh(); }
      else if (k === 'more') loadMore();
      else if (k === 'add') { touched = true; select('friends'); const i = doc.getElementById('soc-add-friend-input'); if (i) { try { i.focus(); i.scrollIntoView({ block: 'center' }); } catch (_) {} } }
      else if (k === 'start') { if (global.showView) global.showView('new'); }
      return;
    }
    const c = e.target.closest('.v30-fd-card'); if (c) openCard(c);
  }
  function onKey(e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('v30-fd-card')) { e.preventDefault(); openCard(e.target); }
  }
  function onSocialShown() {
    touched = false;
    const v = V(); if (v && v.check) v.check();
    if (mode()) { sync(); pickOpening(); } else probeFeed();
  }
  function init() {
    const SU = global.SocialUI;
    if (SU && typeof SU.switchSocialTab === 'function' && !SU.switchSocialTab.__v30) {
      origSwitch = SU.switchSocialTab.bind(SU);
      const w = function (tab) { if (tab === 'feed' && doc.getElementById('soc-tab-feed')) return select('feed'); return select(tab === 'groups' ? 'groups' : 'friends'); };
      w.__v30 = true; SU.switchSocialTab = w;
    }
    doc.addEventListener('click', onClick, true);
    doc.addEventListener('keydown', onKey);
    const view = doc.getElementById('view-social');
    if (view && global.MutationObserver) {
      let was = view.classList.contains('active');
      new MutationObserver(() => { const now = view.classList.contains('active'); if (now && !was) onSocialShown(); if (!now && was) stopTimer(); was = now; }).observe(view, { attributes: true, attributeFilter: ['class'] });
    }
    // requests that arrive after the tab opened: move to Friends unless the user already picked a segment
    const pend = doc.getElementById('soc-pending-card');
    if (pend && global.MutationObserver) new MutationObserver(() => { if (pendingShown() && socialActive() && !touched && feedSelected()) select('friends'); }).observe(pend, { attributes: true, attributeFilter: ['hidden', 'class'] });
    // the empty state depends on the friends count
    const fl = doc.getElementById('soc-friends-list');
    if (fl && global.MutationObserver) new MutationObserver(() => { if (doc.getElementById('soc-panel-feed') && !F.games.length) render(); }).observe(fl, { childList: true });
    const v = V(); if (v && v.onChange) v.onChange((isOn) => { if (isOn) { probeFeed(); } else { guardUser(); FA = null; FAuid = null; sync(); } });
    global.addEventListener('offline', () => { if (doc.getElementById('soc-panel-feed') || mode()) sync(); });
    global.addEventListener('online', () => { sync(); if (feedSelected() && socialActive()) refresh(); });
    if (!user()) cache.clear();
  }
  global.TallyItV30Feed = { mode, probe: probeFeed, refresh, loadMore, select, sync, dropOwn, _state: F, pure: PURE };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})(typeof window !== 'undefined' ? window : globalThis);
