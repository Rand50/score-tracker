/* ==========================================================================
   TallyIt v26 - History past-game detail + owner edit (window.TallyItV26History)

   Tap any saved game in History -> read-only scorecard (players, final scores,
   winner, placements, round-by-round, variation, date, Edited marker).
   The creator gets Edit: a per-mode editor (rounds table / category grid /
   elimination order / final scores), a review step with the change summary,
   then save (cloud: TallyItV26Backend.updateGame, local: engine write-back).

   Data layer (Score Tracker Scoring): window.TallyItRecordTools
     describeRecord / recomputeRecord / canEditRecord / buildSharedEdit
   Backend (Score Tracker Auth): window.TallyItV26Backend
     getGameDetail(id) / updateGame(id, payload, {expectedEditedAt}) / canEditGame
   Engine seam (v26 hunk in engine.js): window.TallyItV26HistoryEngine
     entries() / local(id) / user() / games() / applyLocalEdit(id, rec) / refresh() / refreshSocial()

   Every external name goes through ADAPTER / TOOLS below, so a renamed API is
   a one-line swap: TallyItV26History.setAdapter({...}) / setTools({...}).
   No emojis; SVG icons use a 1.75px stroke; selectors are .v26-hist-*.
   ========================================================================== */
(function (global) {
  'use strict';
  const doc = global.document;
  if (!doc) return;
  const ENG = () => global.TallyItV26HistoryEngine || null;
  const BE = () => global.TallyItV26Backend || null;
  const THEMES = { flip7: 'theme-flip7', '7wonders': 'theme-seven-wonders', carcassonne: 'theme-carcassonne', catan: 'theme-catan',
    ohhell: 'theme-ohhell', hearts: 'theme-hearts', nertz: 'theme-nertz', rummikub: 'theme-rummikub', qwirkle: 'theme-qwirkle', spoons: 'theme-spoons', other: null };

  // ---------------- small utils ----------------
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const clone = (o) => (o == null ? o : JSON.parse(JSON.stringify(o)));
  // UI-only keys fromDetail() adds; never sent back to the server
  const UI_KEYS = ['_v26links', 'createdByName', 'edited_by_name', 'source', 'isShared', 'roundsCount', 'myScore', 'didIWin', 'playedAt', 'sharedByName'];
  const stripUi = (rec) => { const o = clone(rec) || {}; UI_KEYS.forEach((k) => delete o[k]); return o; };
  // Marks a local History copy as edited so the old share path (saveSharedGame) never re-uploads it over the edit
  const markEdited = (rec, at, byName) => { rec.edited = true; rec.edited_at = at || rec.edited_at || new Date().toISOString(); if (byName) rec.edited_by_name = byName; rec.meta = { ...(rec.meta || {}), edited_at: rec.edited_at }; return rec; };
  const isPlainStandard = (v) => /^\s*standard\s*$/i.test(String(v || ''));
  const fmtDate = (d) => { const t = Date.parse(d || ''); if (!t) return ''; try { return new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }); } catch (_) { return new Date(t).toDateString(); } };
  const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const svg = (inner, cls) => `<svg class="v26-hist-ic${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${inner}</svg>`;
  const IC = {
    back: svg('<path d="M15 18l-6-6 6-6"/>'),
    close: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
    edit: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>'),
    crown: svg('<path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8z"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
    up: svg('<path d="M12 19V5M6 11l6-6 6 6"/>'),
    down: svg('<path d="M12 5v14M6 13l6 6 6-6"/>'),
    trash: svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
    plus: svg('<path d="M12 5v14M5 12h14"/>'),
    check: svg('<path d="M5 12.5l4.5 4.5L19 7"/>'),
    refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>'),
    pencilSm: svg('<path d="M4 20h4L19 9l-4-4L4 16v4z"/>', 'v26-hist-ic-sm'),
    chev: svg('<path d="M9 6l6 6-6 6"/>', 'v26-hist-ic-sm'),
    info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>', 'v26-hist-ic-sm'),
    link: svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>', 'v26-hist-ic-xs')
  };

  // ---------------- swappable tools (Score Tracker Scoring) ----------------
  const TOOLS = {
    describe: (rec) => global.TallyItRecordTools.describeRecord(rec),
    recompute: (rec, edits, opts) => global.TallyItRecordTools.recomputeRecord(rec, edits, opts),
    canEdit: (rec, user) => global.TallyItRecordTools.canEditRecord(rec, user),
    // Auth's update_game_record takes buildSharedEdit() output (or a bare payload, back-compat)
    sharedEdit: (before, after) => { const b = stripUi(before), a = stripUi(after); delete b.sharedGameId; delete a.sharedGameId; const RT = global.TallyItRecordTools; return RT && RT.buildSharedEdit ? RT.buildSharedEdit(b, a) : a; },
    ready: () => !!(global.TallyItRecordTools && global.TallyItRecordTools.describeRecord)
  };

  // ---------------- backend adapter (Score Tracker Auth) ----------------
  // All calls resolve; never throw. Shapes: {ok:true,...} | {ok:false, error, unavailable?, forbidden?, conflict?}
  const norm = (r) => {
    if (!r || typeof r !== 'object') return { ok: false, error: 'error' };
    if (r.ok) return r;
    const e = String(r.error || (r.unavailable ? 'unavailable' : 'error'));
    return { ...r, ok: false, error: e, unavailable: !!r.unavailable || e === 'unavailable', forbidden: e === 'forbidden', conflict: e === 'conflict', tooMany: e === 'too_many' };
  };
  const ADAPTER = {
    // v28: after this long without a cloud detail, History shows the device copy (owner keeps Edit) and swaps in the cloud copy when it arrives
    detailTimeoutMs: 8000,
    async getDetail(sharedId) {
      const b = BE(); if (!b || typeof b.getGameDetail !== 'function') return { ok: false, error: 'unavailable', unavailable: true };
      try { return norm(await b.getGameDetail(sharedId)); } catch (e) { return { ok: false, error: 'error', message: String(e && e.message || e) }; }
    },
    async update(sharedId, edit, opts) {
      const b = BE(); if (!b || typeof b.updateGame !== 'function') return { ok: false, error: 'unavailable', unavailable: true };
      try { return norm(await b.updateGame(sharedId, edit, opts || {})); } catch (e) { return { ok: false, error: 'error', message: String(e && e.message || e) }; }
    },
    user: () => { const E = ENG(); return E && E.user ? E.user() : null; },
    entries: () => { const E = ENG(); try { return E ? E.entries() : []; } catch (_) { return []; } },
    local: (id) => { const E = ENG(); return E && E.local ? E.local(id) : null; },
    saveLocal: (id, rec) => { const E = ENG(); return !!(E && E.applyLocalEdit && E.applyLocalEdit(id, rec)); },
    refresh: () => { const E = ENG(); if (E && E.refresh) E.refresh(); },
    refreshSocial: () => { const E = ENG(); if (E && E.refreshSocial) { try { E.refreshSocial(); } catch (_) {} } },
    games: () => { const E = ENG(); return (E && E.games && E.games()) || (global.ScoreTracker && global.ScoreTracker.GAMES) || []; },
    // v27: owner-only Delete + Link players moved here from the History rows (engine's existing deleteHistoryEntry + confirm)
    canDelete: (e) => { const E = ENG(); try { return !!(E && E.canDelete && e && E.canDelete(e)); } catch (_) { return false; } },
    remove: async (gid, sid) => { const E = ENG(); if (!E || !E.deleteEntry) return false; try { return !!(await E.deleteEntry(gid, sid)); } catch (_) { return false; } },
    linkButton: (e) => { const E = ENG(); try { return (E && E.linkButton && e && E.linkButton(e)) || ''; } catch (_) { return ''; } }
  };

  // Build one record from Auth's detail row (+ the local copy for anything the payload lacks).
  function fromDetail(game, base) {
    const payload = (game && game.payload && typeof game.payload === 'object') ? game.payload : {};
    const rec = { ...(base || {}), ...clone(payload) };
    const gk = game.game_key || game.game_type || payload.type || (base && base.type) || 'other';
    rec.type = gk; rec.game_key = gk;
    rec.id = (base && base.id) || payload.id || game.id;
    rec.sharedGameId = String(game.id || (base && base.sharedGameId) || '');
    rec.version = payload.version || game.variation_name || (base && base.version) || null;
    if (game.variation_name && !rec.v22VariationName && game.variation_key && /^house|custom/i.test(String(game.variation_key))) rec.v22VariationName = game.variation_name;
    rec.endTime = payload.endTime || game.played_at || (base && base.endTime) || game.created_at || null;
    if (!Array.isArray(rec.rounds) || !rec.rounds.length) rec.rounds = Array.isArray(game.rounds) ? game.rounds : (rec.rounds || []);
    if (!Array.isArray(rec.players) || !rec.players.length) {
      rec.players = (game.players || []).map((p) => ({ name: p.name || p.display_name, score: num(p.score), userId: p.user_id || null, isWinner: !!p.is_winner }));
    }
    if (game.winner != null) rec.winner = game.winner;
    rec.created_by = game.created_by || rec.created_by || rec.createdBy || null;
    rec.createdBy = rec.created_by;
    rec.createdByName = game.created_by_name || null;
    rec.edited_at = game.edited_at || null;
    rec.edited_by_name = game.edited_by_name || null;
    if (rec.target == null && game.target != null) rec.target = game.target;
    if (!rec.client_game_id && game.client_game_id) rec.client_game_id = game.client_game_id;
    // linked-account badges: per-member participants (teams) + top-level player rows
    const links = {};
    const addLink = (p) => { if (!p) return; const label = p.account_name || (p.linked_via ? 'Linked' : '') || (p.user_id ? 'Linked' : ''); if (!label) return;
      [p.display_name, p.name, p.name_key].forEach((n) => { if (n) links[String(n).trim().toLowerCase()] = label; }); };
    (game.participants || []).forEach(addLink);
    (game.players || []).forEach((p) => { addLink(p); (p.members || []).forEach(addLink); });
    rec._v26links = links;
    // Payload players are anonymized without deleted_at. Stamp it from this detail game.
    const RT = global.TallyItRecordTools;
    if (RT && typeof RT.stampDeletedAt === 'function') RT.stampDeletedAt(rec, game);
    return rec;
  }

  // ---------------- public seam: getGame / isOwner / updateGame ----------------
  // v28 (QA-001 / UI-015): when a shared game's cloud detail fails, is missing or is slow, ownership comes from the record on this
  // device (createdBy / created_by) vs the signed-in user instead of defaulting to read-only. A server "forbidden" answer, a record
  // with no recorder id, or a different recorder stays read-only. A cloud detail that does load stays authoritative.
  // ---------------- v28: owner edits made before the cloud copy loaded ----------------
  // The edit is written to the device copy first, flagged meta.v28PendingEdit = { at, sharedId, base }, then sent through the
  // normal owner-edit save (update_game_record). base = the cloud edited_at the edit was made on top of (null if never known).
  // Offline / unavailable / error: stays pending and retries on the next History load and on 'online'.
  // Refused (forbidden, not owner, seat/account deleted): the cloud copy replaces the device copy and the game turns read-only.
  // Both changed (cloud edited_at moved past base): the newer edit wins by time (pending.at vs cloud edited_at).
  const PENDING = 'v28PendingEdit';
  const REFUSED = ['forbidden', 'not_owner', 'seat_deleted', 'game_deleted', 'deleted', 'account_deleted'];
  // Terminal (never resent): the cloud cannot take this edit. The device keeps the edit; the pending flag is cleared; console.warn only.
  const TERMINAL = ['invalid_payload', 'invalid_input', 'not_found'];
  const MAX_TRIES = 20, MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;   // network / offline retries: 20 failed attempts or 7 days, whichever first
  const tsOf = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : 0; };
  const pendingOf = (rec) => (rec && rec.meta && rec.meta[PENDING] && rec.meta[PENDING].at ? rec.meta[PENDING] : null);
  function pendingWins(rec, game) {
    const p = pendingOf(rec); if (!p) return false;
    const cloudAt = tsOf(game && game.edited_at);
    if (!cloudAt) return true;                                       // cloud never edited: nothing newer there
    if (p.base && cloudAt <= tsOf(p.base)) return true;               // cloud unchanged since this edit was made
    return tsOf(p.at) >= cloudAt;                                     // both changed: newest wins
  }
  const withoutSyncMeta = (rec) => { const o = clone(rec) || {}; if (o.meta) { o.meta = { ...o.meta }; delete o.meta[PENDING]; delete o.meta.v28SyncRefused; delete o.meta.v28CloudEditedAt; delete o.meta.v28SyncDropped; } return o; };
  function cloudEdit(before, after, sharedId) {
    const e = TOOLS.sharedEdit(withoutSyncMeta(before), withoutSyncMeta(after));
    if (e && typeof e === 'object' && e.game && sharedId) e.game_id = String(sharedId); // the device copy's id is not the cloud id
    return e;
  }
  function markRefused(localId, game) {
    if (game && syncLocal(localId, game, null)) return;
    const cur = ADAPTER.local(localId); if (!cur) return;
    const next = clone(cur); next.meta = { ...(next.meta || {}), v28SyncRefused: new Date().toISOString() }; delete next.meta[PENDING];
    ADAPTER.saveLocal(localId, stripUi(next));
  }
  const inflight = {};
  function syncPending(localId) {
    const key = String(localId || '');
    if (!key) return Promise.resolve({ ok: true, status: 'none' });
    if (inflight[key]) return inflight[key];
    const run = (async () => {
      const first = ADAPTER.local(key), p0 = pendingOf(first);
      if (!first || !p0) return { ok: true, status: 'none' };
      const sid = String(p0.sharedId || first.sharedGameId || '');
      if (!sid || !ADAPTER.user()) return { ok: false, status: 'pending', error: 'not_signed_in' };
      if (Date.now() - tsOf(p0.at) >= MAX_AGE_MS) return dropPending(key, p0, sid, 'expired');
      const res = await attemptSync(key, sid);
      if (res.status !== 'pending' || res.error === 'edited_again') return res;
      if (TERMINAL.includes(String(res.error))) return dropPending(key, p0, sid, res.error);
      return countRetry(key, p0, sid, res);
    })();
    inflight[key] = run;
    const done = () => { if (inflight[key] === run) delete inflight[key]; };
    run.then(done, done);
    return run;
  }
  // v28: stop resending an edit the cloud will not take; the device keeps the edit, nothing is shown to the user
  function dropPending(key, p0, sid, reason) {
    const cur = ADAPTER.local(key), p = pendingOf(cur);
    if (cur && p && p.at === p0.at) {
      const next = clone(cur); next.meta = { ...next.meta, v28SyncDropped: { at: new Date().toISOString(), reason, editAt: p.at, tries: Math.max(Number(p.tries) || 0, Number(p0.tries) || 0) } };
      delete next.meta[PENDING];
      ADAPTER.saveLocal(key, stripUi(next));
    }
    try { const c = global.console; if (c && c.warn) c.warn('[TallyIt v28] History edit not synced to the cloud (' + reason + '); stopped retrying and kept the copy on this device.', { game: sid, local: key, editAt: p0.at }); } catch (_) {}
    return { ok: false, status: 'dropped', error: reason, sharedId: sid };
  }
  function countRetry(key, p0, sid, res) {
    const cur = ADAPTER.local(key), p = pendingOf(cur);
    if (!cur || !p || p.at !== p0.at) return res;                     // edited again meanwhile: the new edit starts its own count
    const tries = (Number(p.tries) || 0) + 1;
    if (tries >= MAX_TRIES) return dropPending(key, { ...p, tries }, sid, 'max_retries');
    if (Date.now() - tsOf(p.at) >= MAX_AGE_MS) return dropPending(key, { ...p, tries }, sid, 'expired');
    const next = clone(cur); next.meta = { ...next.meta, [PENDING]: { ...p, tries, lastTry: new Date().toISOString() } };
    ADAPTER.saveLocal(key, stripUi(next));
    return { ...res, tries };
  }
  async function attemptSync(key, sid) {
      for (let attempt = 0; attempt < 2; attempt++) {
        const r = await ADAPTER.getDetail(sid);
        let game = null;
        if (r.ok && r.game) {
          game = r.game;
          if (!(game.can_edit || game.is_owner)) { markRefused(key, game); return { ok: false, status: 'refused', error: 'forbidden', game, sharedId: sid }; }
        } else if (r.forbidden || REFUSED.includes(String(r.error))) { markRefused(key, null); return { ok: false, status: 'refused', error: r.error, game: null, sharedId: sid }; }
        else if (r.error !== 'not_found') return { ok: false, status: 'pending', error: r.error || 'error' };
        const cur = ADAPTER.local(key), p = pendingOf(cur);
        if (!cur || !p) return { ok: true, status: 'none' };
        if (game && !pendingWins(cur, game)) { syncLocal(key, game, null); return { ok: true, status: 'superseded', game, sharedId: sid }; }
        const before = game ? fromDetail(game, cur) : cur;
        const u = await ADAPTER.update(sid, cloudEdit(before, cur, sid), { expectedEditedAt: game ? (game.edited_at || null) : null });
        if (u.ok) {
          const now = ADAPTER.local(key), pn = pendingOf(now);
          if (pn && pn.at !== p.at) {
            // edited again while this save was in flight: keep the newer edit pending, now based on the copy just written
            const next = clone(now); next.meta = { ...next.meta, [PENDING]: { ...pn, base: (u.game && u.game.edited_at) || pn.base || null } };
            ADAPTER.saveLocal(key, stripUi(next));
            return { ok: false, status: 'pending', error: 'edited_again' };
          }
          syncLocal(key, u.game || null, cur);
          ADAPTER.refreshSocial();
          return { ok: true, status: 'synced', game: u.game || null, sharedId: sid };
        }
        if (u.conflict) continue;                                      // cloud moved between read and write: re-read and decide again
        if (u.forbidden || REFUSED.includes(String(u.error))) {
          let g2 = null; try { const d2 = await ADAPTER.getDetail(sid); if (d2.ok && d2.game) g2 = d2.game; } catch (_) {}
          markRefused(key, g2); return { ok: false, status: 'refused', error: u.error, game: g2, sharedId: sid };
        }
        return { ok: false, status: 'pending', error: u.error || 'error' };
      }
      return { ok: false, status: 'pending', error: 'conflict' };
  }
  let lastSweep = 0;
  function syncPendingAll(force) {
    if (!ADAPTER.user()) return Promise.resolve([]);
    // v30: the same loop retries a "Log and post" whose post did not go through (posted_pending); a no-op until v30 is live
    try { const V30 = global.TallyItV30; if (V30 && typeof V30.retryPending === 'function') V30.retryPending(!!force); } catch (_) {}
    const now = Date.now();
    if (!force && now - lastSweep < 15000) return Promise.resolve([]);
    lastSweep = now;
    const ids = []; ADAPTER.entries().forEach((e) => { const l = e && ADAPTER.local(e.id); if (l && pendingOf(l)) ids.push(String(l.id)); });
    return Promise.all(ids.map((id) => syncPending(id).then((res) => { applySync(id, res); return { id, ...res }; })));
  }
  // Reflect a sync result in the open sheet (if it shows that game)
  function applySync(localId, res) {
    if (!S || !S.data || !S.data.ok || String(S.data.localId || '') !== String(localId) || !res) return;
    const user = ADAPTER.user(), local = ADAPTER.local(localId);
    if (res.status === 'synced' || res.status === 'superseded' || (res.status === 'refused' && res.game)) {
      const c = res.game ? cloudResult({ ok: true, game: res.game }, local, local, user, res.sharedId) : null;
      if (c) S.data = res.status === 'refused' ? { ...c, canEdit: false, notice: 'Only the player who recorded this game can edit it. Showing the cloud copy.' } : c;
      else if (local) S.data = { ...S.data, record: clone(local), original: clone(local), pending: false, notice: '' };
    } else if (res.status === 'refused') {
      S.data = { ...S.data, record: clone(local || S.data.record), original: clone(local || S.data.record), canEdit: false, pending: false, notice: 'Only the player who recorded this game can edit it.' };
    } else if (res.status === 'dropped') {
      S.data = { ...S.data, pending: false, notice: '' };             // terminal: console.warn only, nothing shown
    } else if (res.status === 'pending') {
      S.data = { ...S.data, pending: true, notice: 'Saved on this device. It will sync to the cloud when you are back online.' };
    } else return;
    S.late = null;
    if (S.mode === 'view' && !S.busy) render();
  }

  function ownsFallback(rec, user, r) {
    if (!rec || !user || (r && r.forbidden)) return false;
    if (rec.meta && rec.meta.v28SyncRefused) return false; // the server already refused this user's edit
    try { const c = TOOLS.ready() ? TOOLS.canEdit(rec, user) : null; return !!(c && c.canEdit && c.reason === 'creator'); } catch (_) { return false; }
  }
  function cloudResult(r, fallback, local, user, sharedId, entry) {
    if (!r || !r.ok || !r.game) return null;
    // v29: a shared game whose created_by is null belongs to a deleted account; it is never editable here
    // (canEditRecord treats a missing created_by as a local record, so check it before asking the tools)
    const creatorGone = creatorDeleted(r.game, entry);
    const be = r.game.can_edit === false || r.game.canEdit === false ? false : !!(r.game.can_edit || r.game.is_owner);
    if (be && !creatorGone && local && pendingWins(local, r.game)) {
      // v28: this device holds a newer owner edit that has not synced yet; an older cloud copy never replaces it
      return { ok: true, record: clone(local), original: clone(local), game: r.game, source: 'local', sharedId, localId: local.id, canEdit: true, pending: true,
        notice: 'Your latest edit is saved on this device and is syncing to the cloud.' };
    }
    const rec = fromDetail(r.game, fallback);
    let rt = true; try { rt = TOOLS.ready() ? !!TOOLS.canEdit(rec, user).canEdit : be; } catch (_) { rt = be; }
    return { ok: true, record: rec, original: clone(rec), game: r.game, source: 'cloud', sharedId, localId: local ? local.id : null, canEdit: be && rt && !creatorGone, creatorGone, notice: '' };
  }
  async function getGame(id, opts) {
    const o = opts || {};
    const sid = String(id || '');
    const entry = ADAPTER.entries().find((g) => g && (String(g.id || '') === sid || String(g.sharedGameId || '') === sid)) || null;
    const local = ADAPTER.local(entry ? entry.id : sid);
    const user = ADAPTER.user();
    const sharedId = entry && entry.sharedGameId ? String(entry.sharedGameId) : (!entry && !local ? sid : '');
    const fallback = local || entry;
    if (sharedId && user) {
      const req = Promise.resolve(ADAPTER.getDetail(sharedId)).catch((e) => ({ ok: false, error: 'error', message: String(e && e.message || e) }));
      const ms = Number(ADAPTER.detailTimeoutMs);
      let r = null, timer = null;
      if (fallback && ms > 0) {
        const SLOW = {};
        r = await Promise.race([req, new Promise((res) => { timer = setTimeout(() => res(SLOW), ms); })]);
        clearTimeout(timer);
        if (r === SLOW) {
          // slow cloud: show the device copy now (owner keeps Edit); the cloud answer, if it comes, replaces it via onLate
          req.then((late) => { const now = local ? (ADAPTER.local(local.id) || local) : null; const c = cloudResult(late, now || fallback, now, user, sharedId, entry); if (c && typeof o.onLate === 'function') { try { o.onLate(c); } catch (_) {} } });
          return { ok: true, record: clone(fallback), original: clone(fallback), game: null, source: 'local', sharedId, localId: local ? local.id : null,
            canEdit: ownsFallback(fallback, user, null) && !creatorDeleted(null, entry), creatorGone: creatorDeleted(null, entry), pending: true, notice: 'Showing the copy saved on this device while the latest version loads.' };
        }
      } else r = await req;
      const c = cloudResult(r, fallback, local, user, sharedId, entry);
      if (c) return c;
      if (!fallback) return { ok: false, forbidden: !!r.forbidden, error: r.error || 'error' };
      const notice = r.forbidden ? 'You can view this game but only its creator can change it.'
        : r.unavailable ? '' : 'Showing the copy saved on this device.';
      return { ok: true, record: clone(fallback), original: clone(fallback), game: null, source: 'local', sharedId, localId: local ? local.id : null, canEdit: ownsFallback(fallback, user, r) && !creatorDeleted(null, entry), creatorGone: creatorDeleted(null, entry), notice };
    }
    if (!fallback) return { ok: false, error: 'not_found' };
    // local-only game (never synced): the creator is this device
    let can = false; try { can = !!(local && TOOLS.ready() && TOOLS.canEdit(local, user).canEdit); } catch (_) { can = false; }
    if (sharedId) can = false; // a cloud game with no signed-in user stays read-only
    const gone = creatorDeleted(null, entry);
    if (gone) can = false; // v29: a shared copy without a creator is a deleted player's game, not a local record
    return { ok: true, record: clone(fallback), original: clone(fallback), game: null, source: 'local', sharedId: '', localId: local ? local.id : null, canEdit: can, creatorGone: gone, notice: '' };
  }
  // v29: the shared row (or the merged History entry built from it) says created_by is null
  function creatorDeleted(game, entry) {
    if (game && Object.prototype.hasOwnProperty.call(game, 'created_by')) return game.created_by == null && !game.is_owner;
    if (entry && (entry.source === 'shared' || entry.isShared) && entry.sharedGameId && !entry.createdBy && !entry.created_by) return true;
    return false;
  }
  function isOwner(record, game) {
    const user = ADAPTER.user();
    let rt = false; try { rt = !!(TOOLS.ready() && TOOLS.canEdit(record, user).canEdit); } catch (_) { rt = false; }
    if (game) return rt && game.can_edit !== false && !creatorDeleted(game, null) && !!(game.can_edit || game.is_owner);
    const b = BE(); if (b && typeof b.canEditGame === 'function' && record && (record.sharedGameId || record.created_by)) { try { return rt && !!b.canEditGame(record); } catch (_) { return false; } }
    return rt;
  }
  async function updateGame(id, payload, opts) { return ADAPTER.update(id, payload, opts); }

  // ---------------- view state ----------------
  let S = null; // { id, data, mode:'view'|'edit'|'review', draft, result, msg, busy, theme, prevFocus }
  let root = null;

  function ensureRoot() {
    if (root && doc.body.contains(root)) return root;
    root = doc.createElement('div');
    root.id = 'v26-hist-sheet';
    root.className = 'v26-hist-sheet';
    root.hidden = true;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-labelledby', 'v26-hist-title');
    doc.body.appendChild(root);
    // v27: "Link players" now opens from this sheet. Its sheet is injected inside #app-shell (a z-index 1 stacking context), so at z-index 900 it still
    // paints UNDER this sheet (z-index 450) and cannot be tapped. Hoist it to <body> so its own z-index applies.
    const lk = doc.getElementById('v24-link-sheet'); if (lk && lk.parentElement !== doc.body) doc.body.appendChild(lk);
    watchLinkRows();
    root.addEventListener('click', onSheetClick);
    root.addEventListener('input', onSheetInput);
    root.addEventListener('change', onSheetInput);
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); if (S && S.mode !== 'view') { S.mode = 'view'; S.result = null; render(); } else close(); } });
    return root;
  }
  function setTheme(gk) {
    const cls = THEMES[gk] || null;
    if (S && S.theme && S.theme !== cls && S.themeAdded) doc.body.classList.remove(S.theme);
    if (cls && !doc.body.classList.contains(cls)) { doc.body.classList.add(cls); S.themeAdded = true; } else if (cls) S.themeAdded = false;
    S.theme = cls;
  }
  function clearTheme() { if (S && S.theme && S.themeAdded) doc.body.classList.remove(S.theme); }

  async function open(id, opts) {
    if (!id) return false;
    ensureRoot();
    const prevFocus = (opts && opts.returnFocus) || doc.activeElement;
    if (S) clearTheme();
    S = { id: String(id), data: null, mode: 'view', draft: null, result: null, msg: '', busy: true, theme: null, themeAdded: false, prevFocus };
    root.hidden = false;
    root.classList.toggle('v26-hist-reduced', !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches));
    root.classList.remove('v26-hist-enter'); void root.offsetWidth; root.classList.add('v26-hist-enter');
    clearTimeout(root._v26EnterTimer);
    root._v26EnterTimer = setTimeout(function () { root.classList.remove('v26-hist-enter'); }, 320);
    doc.documentElement.style.setProperty('overflow', 'hidden');
    render();
    const data = await getGame(id, { onLate: (late) => {
      // v28: a slow cloud detail arrived after the device copy was shown; it is authoritative (e.g. created_by null = read-only)
      if (!S || S.id !== String(id) || !S.data || S.data.source !== 'local') return;
      if (S.mode === 'view' && !S.busy) { S.data = late; render(); } else S.late = late;
    } });
    if (!S || S.id !== String(id)) return false;
    S.data = data; S.busy = false;
    if (data.ok && data.localId && pendingOf(ADAPTER.local(data.localId))) { const lid = data.localId; S.sync = syncPending(lid).then((res) => { applySync(lid, res); return res; }); }
    if (data.ok) setTheme(gameKey(data.record));
    render();
    const t = root.querySelector('#v26-hist-title'); if (t) { try { t.focus({ preventScroll: true }); } catch (_) { t.focus(); } }
    return true;
  }
  function close() {
    if (!root) return;
    clearTheme();
    const pf = S && S.prevFocus;
    S = null; root.hidden = true; root.innerHTML = '';
    doc.documentElement.style.removeProperty('overflow');
    if (pf && pf.focus && doc.body.contains(pf)) { try { pf.focus({ preventScroll: true }); } catch (_) {} }
  }
  async function reload() { if (!S) return; const id = S.id, pf = S.prevFocus; await open(id, { returnFocus: pf }); }

  function gameKey(rec) { try { return global.TallyItRecordTools ? global.TallyItRecordTools.gameKeyOf(rec) : String(rec.type || 'other'); } catch (_) { return 'other'; } }
  function gameMeta(gk) { return (ADAPTER.games() || []).find((g) => g.id === gk) || null; }

  // ---------------- rendering ----------------
  function render() {
    if (!root || !S) return;
    if (S.busy) { root.innerHTML = frame('Game details', '', `<div class="v26-hist-quiet" role="status">Loading game...</div>`); return; }
    if (S.late && S.mode === 'view') { S.data = S.late; S.late = null; }
    const d = S.data;
    if (!d || !d.ok) {
      const msg = d && d.forbidden ? 'This game is private to its players.' : 'This game could not be found.';
      root.innerHTML = frame('Game details', '', `<div class="v26-hist-quiet" role="status">${esc(msg)}</div>`); return;
    }
    if (!TOOLS.ready()) { root.innerHTML = frame('Game details', '', `<div class="v26-hist-quiet" role="status">Game details are not available yet.</div>`); return; }
    let model;
    try { model = TOOLS.describe(d.record); } catch (e) { root.innerHTML = frame('Game details', '', `<div class="v26-hist-quiet" role="status">This game could not be displayed.</div>`); return; }
    LINKS = (d.record && d.record._v26links) || {};
    root.setAttribute('data-game', model.gameKey);
    root.setAttribute('data-mode', S.mode);
    const lockNote = S.mode === 'view' && S.msg ? `<div class="v26-hist-locknote" role="alert">${IC.lock}<span>${esc(S.msg)}</span></div>` : '';
    if (S.mode === 'view') {
      root.innerHTML = frame(model.gameName, d.canEdit ? `<button type="button" class="v26-hist-btn v26-hist-btn-edit" data-act="edit">${IC.edit}<span>Edit</span></button>` : '', lockNote + viewBody(model, d));
      const v30 = global.TallyItV30; if (v30 && typeof v30.decorateDetail === 'function') { try { v30.decorateDetail(root, d); } catch (_) {} } // v30: Note + Friends sections
    }
    else if (S.mode === 'edit') root.innerHTML = frame('Edit ' + model.gameName, '', editBody(model, d), editFoot());
    else root.innerHTML = frame('Review changes', '', reviewBody(model, d), reviewFoot());
  }
  function frame(title, right, body, foot) {
    return `<div class="v26-hist-panel">
      <div class="v26-hist-bar">
        <button type="button" class="v26-hist-iconbtn" data-act="${S && S.mode !== 'view' ? 'cancel' : 'close'}" aria-label="${S && S.mode !== 'view' ? 'Back to scorecard' : 'Back to History'}">${IC.back}</button>
        <h2 id="v26-hist-title" class="v26-hist-title" tabindex="-1">${esc(title)}</h2>
        <div class="v26-hist-bar-right">${right || ''}</div>
      </div>
      <div class="v26-hist-body"><div class="v26-hist-col">${body}</div></div>
      ${foot ? `<div class="v26-hist-foot"><div class="v26-hist-col v26-hist-foot-row">${foot}</div></div>` : ''}
    </div>`;
  }
  function variationOf(rec, model) { const v = rec.v22VariationName || model.version || rec.version || ''; return isPlainStandard(v) ? '' : v; }
  function editedInfo(rec, model) {
    const at = rec.edited_at || (model.edited && model.edited.at) || rec.editedAt || null;
    if (!at) return null;
    return { at, by: rec.edited_by_name || rec.editedByName || null };
  }
  function headerCard(model, d) {
    const rec = d.record, meta = gameMeta(model.gameKey);
    const img = meta && (meta.art || meta.img);
    const ed = editedInfo(rec, model);
    const bits = [variationOf(rec, model), fmtDate(model.date || rec.endTime || rec.startTime)].filter(Boolean);
    return `<div class="v26-hist-head">
      ${img ? `<img class="v26-hist-art" src="${esc(img)}" alt="" width="56" height="56" decoding="async">` : `<span class="v26-hist-art v26-hist-art-ph" aria-hidden="true">${esc((model.gameName || '?').slice(0, 1))}</span>`}
      <div class="v26-hist-head-txt">
        <div class="v26-hist-game">${esc(model.gameName)}</div>
        <div class="v26-hist-sub">${bits.map(esc).join(' <span aria-hidden="true">&middot;</span> ')}</div>
        ${rec.createdByName ? `<div class="v26-hist-sub">Recorded by ${esc(rec.createdByName)}</div>` : ''}
        ${ed ? `<div class="v26-hist-edited" data-edited-at="${esc(ed.at)}">${IC.pencilSm}<span>Edited ${esc(fmtDate(ed.at))}${ed.by ? ' by ' + esc(ed.by) : ''}</span></div>` : ''}
      </div>
    </div>`;
  }
  function winnerBanner(model) {
    if (!model.winnerNames || !model.winnerNames.length) return `<div class="v26-hist-winner v26-hist-winner-none">No winner recorded</div>`;
    const label = model.gameKey === 'spoons' ? 'Last one standing' : model.winnerNames.length > 1 ? 'Winners (tied)' : 'Winner';
    return `<div class="v26-hist-winner" data-winner="${esc(model.winner)}">${IC.crown}<div><div class="v26-hist-winner-k">${label}</div><div class="v26-hist-winner-v">${esc(model.winner)}</div></div></div>`;
  }
  let LINKS = {};
  const linkBadge = (name, userId) => { const l = LINKS[String(name || '').trim().toLowerCase()] || (userId ? 'Linked' : ''); return l ? `<span class="v26-hist-link" title="Linked account">${IC.link}<span>${esc(l)}</span></span>` : ''; };
  function playerLabel(p) {
    const team = p.members && p.members.length;
    return `<span class="v26-hist-pname">${esc(p.name)}${team ? '' : linkBadge(p.name, p.userId)}</span>${team ? `<span class="v26-hist-members">${p.members.map((m) => `<span class="v26-hist-member">${esc(m.name)}${linkBadge(m.name, m.userId)}</span>`).join('')}</span>` : ''}`;
  }
  function standings(model) {
    const rows = model.players.slice().sort((a, b) => a.place - b.place || a.index - b.index);
    const tied = {}; rows.forEach((r) => { tied[r.place] = (tied[r.place] || 0) + 1; });
    const unit = model.gameKey === 'spoons' ? '' : (model.lowWins ? 'Lowest score wins' : '');
    return `<section class="v26-hist-sec" aria-label="Final standings">
      <div class="v26-hist-sec-h"><h3>Final standings</h3>${unit ? `<span class="v26-hist-hint">${unit}</span>` : ''}</div>
      <ol class="v26-hist-standings">${rows.map((p) => {
        const right = model.gameKey === 'spoons'
          ? (p.eliminatedRound != null ? `<span class="v26-hist-out">Out in round ${p.eliminatedRound}</span>` : `<span class="v26-hist-alive">${p.isWinner ? 'Winner' : 'Still in'}</span>`)
          : `<span class="v26-hist-score">${esc(p.score)}</span>`;
        return `<li class="v26-hist-st${p.isWinner ? ' is-winner' : ''}" data-player="${p.index}" data-place="${p.place}">
          <span class="v26-hist-place" aria-label="${ordinal(p.place)} place${tied[p.place] > 1 ? ', tied' : ''}">${p.isWinner ? IC.crown : esc(p.place)}</span>
          <span class="v26-hist-st-name">${playerLabel(p)}${model.gameKey === '7wonders' && p.wonder ? `<span class="v26-hist-members">${esc(p.wonder)}</span>` : ''}</span>
          <span class="v26-hist-st-right">${right}<span class="v26-hist-ord">${ordinal(p.place)}${tied[p.place] > 1 ? ' (tie)' : ''}</span></span>
        </li>`;
      }).join('')}</ol>
    </section>`;
  }
  function shortLabel(r) {
    const L = String(r.label || '');
    if (r.mode === 'reset' || /^Scores reset/i.test(L)) return { top: 'Reset', sub: '' };
    if (r.mode === 'edit_adjustment' || /correction/i.test(L)) return { top: 'Adj.', sub: '' };
    const m = /^(\S+)\s+(\d+)\s*(?:\((.*)\))?/.exec(L);
    if (!m) return { top: L || 'R' + r.number, sub: '' };
    return { top: m[1].charAt(0).toUpperCase() + m[2], sub: m[3] || '' };
  }
  function cellView(model, r, i) {
    const d = r.deltas ? r.deltas[i] : 0;
    const det = r.detail || {};
    if (model.gameKey === 'ohhell' && det.entries && det.entries[i]) {
      const e = det.entries[i];
      return `<span class="v26-hist-pts${e.exact ? ' is-hit' : ''}">${esc(d)}</span><span class="v26-hist-cellsub">${esc(e.bid)}/${esc(e.tricksWon)}</span>`;
    }
    if (model.gameKey === 'hearts' && det.entries && det.entries[i]) {
      const e = det.entries[i], moon = det.shooterIdx === i;
      return `<span class="v26-hist-pts">${esc(d)}</span><span class="v26-hist-cellsub">${moon ? 'Moon' : (num(e.hearts) + 'h' + (e.queenOfSpades ? ' Q' : ''))}</span>`;
    }
    if (r.by != null && r.by !== i && !d) return '<span class="v26-hist-nil" aria-label="no score">&middot;</span>';
    return `<span class="v26-hist-pts${d < 0 ? ' is-neg' : ''}">${esc(d > 0 && r.mode !== 'reset' ? d : d)}</span>`;
  }
  function roundsTable(model) {
    const rounds = model.rounds || [];
    const head = rounds.map((r) => { const s = shortLabel(r); return `<th scope="col" title="${esc(r.label)}"><span class="v26-hist-th">${esc(s.top)}</span>${s.sub ? `<span class="v26-hist-thsub">${esc(s.sub)}</span>` : ''}</th>`; }).join('');
    const body = model.players.map((p) => `<tr class="${p.isWinner ? 'is-winner' : ''}"><th scope="row" class="v26-hist-sticky">${playerLabel(p)}</th>${rounds.map((r) => `<td>${cellView(model, r, p.index)}</td>`).join('')}<td class="v26-hist-total">${esc(p.score)}</td></tr>`).join('');
    const legend = model.gameKey === 'ohhell' ? '<p class="v26-hist-legend">Points, then bid/tricks taken.</p>' : model.gameKey === 'hearts' ? '<p class="v26-hist-legend">Points, then hearts taken (Q = queen of spades).</p>' : '';
    return `<section class="v26-hist-sec" aria-label="Round by round">
      <div class="v26-hist-sec-h"><h3>Round by round</h3><span class="v26-hist-hint">${rounds.length} ${rounds.length === 1 ? 'entry' : 'entries'}</span></div>
      <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="Round by round table, scrolls sideways">
        <table class="v26-hist-table"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th>${head}<th scope="col" class="v26-hist-total">Total</th></tr></thead><tbody>${body}</tbody></table>
      </div>${legend}
    </section>`;
  }
  function categoriesTable(model, title) {
    const cats = model.categories || [];
    const head = cats.map((c) => `<th scope="col" class="${c.tiebreakOnly ? 'is-muted' : ''}"><span class="v26-hist-th v26-hist-th-cat">${esc(c.label)}</span>${c.vp ? `<span class="v26-hist-thsub">${c.vp} VP</span>` : ''}</th>`).join('');
    const body = model.players.map((p) => `<tr class="${p.isWinner ? 'is-winner' : ''}"><th scope="row" class="v26-hist-sticky">${playerLabel(p)}</th>${cats.map((c) => `<td class="${c.tiebreakOnly ? 'is-muted' : ''}"><span class="v26-hist-pts">${esc(c.values[p.index])}</span></td>`).join('')}<td class="v26-hist-total">${esc(p.score)}</td></tr>`).join('');
    return `<section class="v26-hist-sec" aria-label="${esc(title)}">
      <div class="v26-hist-sec-h"><h3>${esc(title)}</h3>${model.gameKey === '7wonders' ? '<span class="v26-hist-hint">Coins break ties</span>' : ''}</div>
      <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="${esc(title)} table, scrolls sideways">
        <table class="v26-hist-table v26-hist-table-cat"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th>${head}<th scope="col" class="v26-hist-total">Total</th></tr></thead><tbody>${body}</tbody></table>
      </div>
    </section>`;
  }
  function eliminationList(model) {
    const rows = model.rounds || [];
    return `<section class="v26-hist-sec" aria-label="Rounds">
      <div class="v26-hist-sec-h"><h3>Round by round</h3><span class="v26-hist-hint">Who went out each round</span></div>
      <ol class="v26-hist-elim">${rows.map((r) => `<li><span class="v26-hist-elim-r">${esc(r.label)}</span><span class="v26-hist-elim-n">${esc(r.eliminated)}</span><span class="v26-hist-out">Out</span></li>`).join('')}
      ${model.winnerNames && model.winnerNames.length ? `<li class="is-winner"><span class="v26-hist-elim-r">Last one standing</span><span class="v26-hist-elim-n">${esc(model.winner)}</span>${IC.crown}</li>` : ''}</ol>
    </section>`;
  }
  function viewBody(model, d) {
    const notes = (model.notes || []).concat(d.notice ? [d.notice] : []);
    let main = '';
    if (model.mode === 'rounds') main = roundsTable(model) + (model.categories && model.categories.length ? categoriesTable(model, model.gameKey === 'catan' ? 'Victory points by category' : 'Categories') : '');
    else if (model.mode === 'categories') main = categoriesTable(model, model.gameKey === 'catan' ? 'Victory points by category' : 'Score by category');
    else if (model.mode === 'eliminations') main = eliminationList(model);
    return headerCard(model, d) + winnerBanner(model)
      + (notes.length ? `<div class="v26-hist-note" role="note">${IC.info}<span>${notes.map(esc).join(' ')}</span></div>` : '')
      + standings(model) + main
      + (!d.canEdit ? `<p class="v26-hist-ro">${IC.lock}<span>${d.creatorGone ? 'Read-only. The player who recorded this game deleted their account.' : 'Read-only' + (d.record && (d.record.createdByName) ? '. Only ' + esc(d.record.createdByName) + ' can edit this game.' : '. Only the player who recorded this game can edit it.')}</span></p>` : '')
      + footerArea(d);
  }
  // v27: muted dice-roll line in the detail footer when meta.diceStats has rolls (list cards no longer show this)
  function diceStatsOf(d) {
    const rec = d && d.record, e = entryFor(d);
    const st = (rec && rec.meta && rec.meta.diceStats) || (e && e.meta && e.meta.diceStats) || null;
    return (st && Number(st.totalRolls) > 0) ? st : null;
  }
  function diceLine(d) {
    const st = diceStatsOf(d); if (!st) return '';
    const n = Number(st.totalRolls);
    return `<p class="v26-hist-dice">${n} dice ${n === 1 ? 'roll' : 'rolls'}</p>`;
  }
  function footerArea(d) {
    const dice = diceLine(d), owner = ownerActions(d);
    if (!dice && !owner) return '';
    return `<div class="v26-hist-foot">${dice}${owner}</div>`;
  }
  // v27: the History list entry behind this sheet (by list id, shared id or local id)
  function entryFor(d) {
    const ids = [S && S.id, d && d.sharedId, d && d.localId].filter(Boolean).map(String);
    return ADAPTER.entries().find((g) => g && (ids.includes(String(g.id || '')) || (g.sharedGameId && ids.includes(String(g.sharedGameId))))) || null;
  }
  // v27: quiet owner-only actions at the end of the scorecard. Non-owners (group members, friends) never get them.
  function ownerActions(d) {
    const e = entryFor(d);
    if (!e || !ADAPTER.canDelete(e) || readOnlyGame(d)) return '';
    const link = linkHtml(ADAPTER.linkButton(e), d);
    return `<div class="v26-hist-owner">${link || ''}<button type="button" class="v26-hist-del" data-act="delete"${S && S.deleting ? ' disabled aria-busy="true"' : ''}>${IC.trash}<span>${S && S.deleting ? 'Deleting...' : 'Delete game'}</span></button></div>`;
  }
  // v29: a shared game whose creator deleted their account (created_by null), or one the server marks can_edit === false,
  // is fully read-only here: no Edit, no Delete game, no Link players.
  function readOnlyGame(d) {
    if (!d) return false;
    if (d.creatorGone) return true;
    const g = d.game; return !!(g && (g.can_edit === false || g.canEdit === false));
  }
  // v29: deleted seats in the same flattened order Link players uses (team members first, else the seat itself).
  // Locked only when deleted_at / deletedAt is set (isDeletedSeat); never by the name "Deleted player".
  function goneFlat(rec) {
    const RT = global.TallyItRecordTools; if (!RT || typeof RT.isDeletedSeat !== 'function' || !rec || !Array.isArray(rec.players)) return [];
    const out = [];
    const gone = (x) => { try { return !!RT.isDeletedSeat(x); } catch (_) { return false; } };
    rec.players.forEach((p) => {
      if (p && Array.isArray(p.members) && p.members.length) p.members.forEach((m) => out.push(gone(m) || gone(p)));
      else out.push(gone(p));
    });
    return out;
  }
  // Link players counts guests; a deleted seat (user_id null) is not a guest anyone can claim, so it leaves the count
  function linkHtml(html, d) {
    if (!html) return '';
    const n = goneFlat(d && d.record).filter(Boolean).length; if (!n) return html;
    const m = /<span class="v24-link-count">(\d+)<\/span>/.exec(html); if (!m) return html;
    const left = Number(m[1]) - n;
    return left > 0 ? html.replace(m[0], `<span class="v24-link-count">${left}</span>`) : '';
  }
  // Link players sheet (v24_link_players.js) renders every user_id-null seat as a pickable guest; lock the deleted ones
  function lockLinkRows() {
    const list = doc.getElementById('v24-player-list'); if (!list || !S || !S.data) return;
    const flags = goneFlat(S.data.record); const rows = list.querySelectorAll('.v24-row');
    if (!flags.some(Boolean) || rows.length !== flags.length) return;
    rows.forEach((row, i) => {
      if (!flags[i] || row.classList.contains('v26-hist-link-gone')) return;
      row.classList.add('v26-hist-link-gone'); row.disabled = true; row.removeAttribute('onclick'); row.setAttribute('aria-disabled', 'true');
      const pill = row.querySelector('.v24-pill'); if (pill) { pill.className = 'v24-pill v26-hist-pill-gone'; pill.textContent = 'Account deleted'; }
      const av = row.querySelector('.v24-avatar'); if (av) { av.classList.remove('v24-avatar-guest'); av.innerHTML = IC.lock; }
      row.querySelectorAll(':scope > svg').forEach((x) => x.remove());
    });
  }
  let linkObs = null;
  function watchLinkRows() {
    if (linkObs || !global.MutationObserver) return;
    const list = doc.getElementById('v24-player-list'); if (!list) return;
    linkObs = new MutationObserver(lockLinkRows); linkObs.observe(list, { childList: true });
  }
  async function removeGame() {
    if (!S || !S.data || S.deleting) return;
    const e = entryFor(S.data); if (!e || !ADAPTER.canDelete(e) || readOnlyGame(S.data)) return;
    const sid = e.sharedGameId || (e.source === 'shared' ? e.id : '');
    const id = S.id; S.deleting = true;
    // engine's deleteHistoryEntry shows the existing "Delete this game from history?" confirm and drops the entry
    // synchronously when accepted (the cloud delete finishes in the background), so close as soon as it is gone
    const p = ADAPTER.remove(String(e.id || ''), String(sid || ''));
    if (S && S.id === id && !entryFor(S.data)) { S.deleting = false; close(); return; }
    const ok = await p;
    if (!S || S.id !== id) return;
    S.deleting = false;
    if (ok) close(); else render();
  }

  // ---------------- edit ----------------
  function startEdit() {
    const model = TOOLS.describe(S.data.record);
    const rec = S.data.record;
    const gone = model.players.map((p) => seatGone(rec, p.index));
    const draft = { mode: model.mode, names: model.players.map((p) => p.name), gone, locked: model.players.map((p, i) => gone[i] || !!p.userId || !!(p.members && p.members.some((m) => m.userId))),
      scores: model.players.map((p) => p.score), rounds: [], del: {}, add: [], cats: {}, order: [] };
    if (model.mode === 'rounds') {
      draft.rounds = model.rounds.map((r) => ({ index: r.index, label: r.label, deltas: r.deltas.slice(), entries: entriesFor(model, rec, r) }));
    }
    if (model.categories) model.categories.forEach((c) => { if (!c.tiebreakOnly || c.key === 'coins') draft.cats[c.key] = c.values.slice(); });
    if (model.gameKey === '7wonders') {
      draft.cats.coins = model.players.map((p, i) => num(((rec.players[i] || {}).scores || {}).treasury));
    }
    if (model.mode === 'eliminations' || model.gameKey === 'spoons') {
      const out = model.players.filter((p) => p.eliminatedRound != null).sort((a, b) => a.eliminatedRound - b.eliminatedRound).map((p) => p.name);
      const rest = model.players.filter((p) => p.eliminatedRound == null).map((p) => p.name);
      draft.order = out.concat(rest); // first out first; the last name is the winner
    }
    S.draft = draft; S.mode = 'edit'; S.result = null; S.msg = '';
    render();
  }
  // v29: a seat is locked only when deleted_at / deletedAt is set (TallyItRecordTools.canEditSeat / isDeletedSeat).
  // The display name "Deleted player" is never the signal: a guest with that name stays editable.
  function seatGone(rec, i) {
    const RT = global.TallyItRecordTools; if (!RT || !rec || !Array.isArray(rec.players)) return false;
    const seat = rec.players[i]; if (!seat) return false;
    try {
      if (typeof RT.canEditSeat === 'function') {
        const c = RT.canEditSeat(rec, i);
        if (c && c.reason === 'seat_deleted') return true;
        if (c && c.canEdit) return false;
      }
      if (typeof RT.isDeletedSeat === 'function') return RT.isDeletedSeat(seat) || (Array.isArray(seat.members) && seat.members.some((m) => RT.isDeletedSeat(m)));
    } catch (_) {}
    return false;
  }
  const lockVal = (v, label) => `<span class="v26-hist-lockval" aria-label="${esc(label)}, locked">${esc(v)}</span>`;
  function entriesFor(model, rec, r) {
    const raw = (rec.rounds || [])[r.index] || {};
    if (model.gameKey === 'ohhell' && Array.isArray(raw.entries)) return raw.entries.map((e) => ({ bid: num(e.bid), tricksWon: num(e.tricksWon) }));
    if (model.gameKey === 'hearts' && Array.isArray(raw.entries)) return raw.entries.map((e) => ({ hearts: num(e.hearts), queenOfSpades: !!e.queenOfSpades, jackOfDiamonds: !!e.jackOfDiamonds }));
    return null;
  }
  const numIn = (attrs, v, label) => `<input class="v26-hist-in" type="number" inputmode="numeric" step="1" ${attrs} value="${esc(v)}" aria-label="${esc(label)}" enterkeyhint="next">`;
  function nameCell(i) {
    const D = S.draft;
    if (D.gone && D.gone[i]) return `<th scope="row" class="v26-hist-sticky"><span class="v26-hist-lockname is-gone">${IC.lock}<span class="v26-hist-gone-txt"><span class="v26-hist-pname">${esc(D.names[i])}</span><span class="v26-hist-gone">Account deleted</span></span></span></th>`;
    return D.locked[i]
      ? `<th scope="row" class="v26-hist-sticky"><span class="v26-hist-lockname" title="Linked account; name comes from their profile">${IC.lock}<span class="v26-hist-pname">${esc(D.names[i])}</span></span></th>`
      : `<th scope="row" class="v26-hist-sticky"><input class="v26-hist-in v26-hist-in-name" type="text" data-k="name" data-i="${i}" value="${esc(D.names[i])}" aria-label="Player ${i + 1} name" maxlength="40" autocomplete="off" enterkeyhint="next"></th>`;
  }
  function editBody(model, d) {
    const D = S.draft, gk = model.gameKey;
    let main = '';
    if (gk === 'spoons') {
      const n = D.order.length;
      const goneName = (nm) => { const ix = D.names.indexOf(nm); return ix >= 0 && !!D.gone[ix]; };
      const cantMove = (k, j) => j < 0 || j >= n || goneName(D.order[k]) || goneName(D.order[j]);
      main = `<section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>Elimination order</h3><span class="v26-hist-hint">First out at the top</span></div>
        <ol class="v26-hist-order">${D.order.map((nm, k) => `<li class="${k === n - 1 ? 'is-winner' : ''}${goneName(nm) ? ' is-gone' : ''}" data-k="${k}">
          <span class="v26-hist-order-r">${k === n - 1 ? 'Winner' : 'Out in round ' + (k + 1)}</span><span class="v26-hist-order-n">${goneName(nm) ? `<span class="v26-hist-lockname is-gone">${IC.lock}<span class="v26-hist-gone-txt"><span class="v26-hist-pname">${esc(nm)}</span><span class="v26-hist-gone">Account deleted</span></span></span>` : esc(nm)}</span>
          <span class="v26-hist-order-btns"><button type="button" class="v26-hist-iconbtn v26-hist-sm" data-act="up" data-k="${k}" aria-label="Move ${esc(nm)} earlier"${cantMove(k, k - 1) ? ' disabled' : ''}>${IC.up}</button><button type="button" class="v26-hist-iconbtn v26-hist-sm" data-act="down" data-k="${k}" aria-label="Move ${esc(nm)} later"${cantMove(k, k + 1) ? ' disabled' : ''}>${IC.down}</button></span>
        </li>`).join('')}</ol></section>`;
    } else if (model.mode === 'rounds' && !(gk === 'catan' && model.categories)) {
      const card = gk === 'hearts' || gk === 'ohhell';
      const live = D.rounds.filter((r) => !D.del[r.index]);
      const anyGone = D.gone.some(Boolean);
      const roundLocked = (r) => anyGone && (card || D.gone.some((g, i) => g && num(r.deltas[i]) !== 0));
      const head = live.map((r) => { const s = shortLabel({ label: r.label, number: r.index + 1 }); const lk = roundLocked(r); return `<th scope="col" title="${esc(r.label)}"><span class="v26-hist-th">${esc(s.top)}</span><button type="button" class="v26-hist-iconbtn v26-hist-xs" data-act="delround" data-r="${r.index}" aria-label="${lk ? 'Cannot delete ' + esc(r.label) + ': it holds a deleted player\'s points' : 'Delete ' + esc(r.label)}"${lk ? ' disabled' : ''}>${IC.trash}</button></th>`; }).join('')
        + D.add.map((a, k) => `<th scope="col"><span class="v26-hist-th">New</span><button type="button" class="v26-hist-iconbtn v26-hist-xs" data-act="delnew" data-a="${k}" aria-label="Remove new round">${IC.trash}</button></th>`).join('');
      const rows = model.players.map((p, i) => `<tr${D.gone[i] ? ' class="is-gone"' : ''}>${nameCell(i)}${live.map((r) => {
        if (D.gone[i]) {
          const e = card && r.entries ? r.entries[i] : null;
          if (e && gk === 'ohhell') return `<td class="v26-hist-ecell">${lockVal('Bid ' + num(e.bid) + ', took ' + num(e.tricksWon), D.names[i] + ', ' + r.label)}</td>`;
          if (e) return `<td class="v26-hist-ecell">${lockVal(num(e.hearts) + ' hearts' + (e.queenOfSpades ? ', Queen' : ''), D.names[i] + ', ' + r.label)}</td>`;
          return `<td>${lockVal(num(r.deltas[i]), D.names[i] + ', ' + r.label)}</td>`;
        }
        if (card && r.entries) {
          const e = r.entries[i];
          return gk === 'ohhell'
            ? `<td class="v26-hist-ecell"><label class="v26-hist-mini"><span>Bid</span>${numIn(`data-k="bid" data-r="${r.index}" data-i="${i}" min="0"`, e.bid, D.names[i] + ' bid, ' + r.label)}</label><label class="v26-hist-mini"><span>Took</span>${numIn(`data-k="took" data-r="${r.index}" data-i="${i}" min="0"`, e.tricksWon, D.names[i] + ' tricks, ' + r.label)}</label></td>`
            : `<td class="v26-hist-ecell"><label class="v26-hist-mini"><span>Hearts</span>${numIn(`data-k="hearts" data-r="${r.index}" data-i="${i}" min="0" max="13"`, e.hearts, D.names[i] + ' hearts, ' + r.label)}</label><label class="v26-hist-chk"><input type="checkbox" data-k="queen" data-r="${r.index}" data-i="${i}"${e.queenOfSpades ? ' checked' : ''}><span>Queen</span></label></td>`;
        }
        return `<td>${numIn(`data-k="delta" data-r="${r.index}" data-i="${i}"`, r.deltas[i], D.names[i] + ', ' + r.label)}</td>`;
      }).join('')}${D.add.map((a, k) => `<td>${D.gone[i] ? lockVal(0, D.names[i] + ', new round') : numIn(`data-k="adddelta" data-a="${k}" data-i="${i}"`, a[i], D.names[i] + ', new round')}</td>`).join('')}</tr>`).join('');
      main = `<section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>Rounds</h3>${card ? '<span class="v26-hist-hint">Points are recalculated from each hand</span>' : '<span class="v26-hist-hint">Points per round</span>'}</div>
        <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="Editable rounds table, scrolls sideways"><table class="v26-hist-table v26-hist-table-edit"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th>${head}</tr></thead><tbody>${rows}</tbody></table></div>
        ${card ? '' : `<button type="button" class="v26-hist-btn v26-hist-btn-ghost" data-act="addround">${IC.plus}<span>Add a round</span></button>`}</section>`;
    } else if (model.categories && model.categories.length) {
      const cats = gk === '7wonders' ? model.categories.filter((c) => c.key !== 'treasury' && c.key !== 'coins').concat([{ key: 'coins', label: 'Coins' }]) : model.categories;
      const keyFor = (c) => (gk === '7wonders' && c.key === 'science' ? 'science.override' : c.key);
      const head = cats.map((c) => `<th scope="col"><span class="v26-hist-th v26-hist-th-cat">${esc(c.label)}</span>${c.vp ? `<span class="v26-hist-thsub">${c.vp} VP each</span>` : c.key === 'coins' ? '<span class="v26-hist-thsub">3 = 1 VP</span>' : c.key === 'science' ? '<span class="v26-hist-thsub">VP</span>' : ''}</th>`).join('');
      const rows = model.players.map((p, i) => `<tr${D.gone[i] ? ' class="is-gone"' : ''}>${nameCell(i)}${cats.map((c) => {
        const k = c.key, v = (D.cats[k] || [])[i];
        if (D.gone[i]) return `<td>${lockVal(v == null ? 0 : v, D.names[i] + ', ' + c.label)}</td>`;
        const lim = k === 'longestRoad' || k === 'largestArmy' ? ' min="0" max="1"' : gk === 'catan' ? ' min="0"' : '';
        return `<td>${numIn(`data-k="cat" data-c="${esc(keyFor(c))}" data-ck="${esc(k)}" data-i="${i}"${lim}`, v == null ? 0 : v, D.names[i] + ', ' + c.label)}</td>`;
      }).join('')}</tr>`).join('');
      main = `<section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>${gk === 'catan' ? 'Victory points by category' : 'Score by category'}</h3><span class="v26-hist-hint">${gk === 'catan' ? 'Counts; one player each for Longest Road and Largest Army' : 'Totals are recalculated'}</span></div>
        <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="Editable category table, scrolls sideways"><table class="v26-hist-table v26-hist-table-edit"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th>${head}</tr></thead><tbody>${rows}</tbody></table></div></section>`;
    } else {
      main = `<section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>Final scores</h3></div>
        <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="Editable final scores"><table class="v26-hist-table v26-hist-table-edit"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th><th scope="col">Score</th></tr></thead>
        <tbody>${model.players.map((p, i) => `<tr${D.gone[i] ? ' class="is-gone"' : ''}>${nameCell(i)}<td>${D.gone[i] ? lockVal(D.scores[i], D.names[i] + ' final score') : numIn(`data-k="score" data-i="${i}"`, D.scores[i], D.names[i] + ' final score')}</td></tr>`).join('')}</tbody></table></div></section>`;
    }
    const names = gk === 'spoons' ? `<section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>Player names</h3></div><div class="v26-hist-names">${model.players.map((p, i) => D.locked[i]
      ? `<span class="v26-hist-lockname${D.gone[i] ? ' is-gone' : ''}">${IC.lock}<span class="v26-hist-pname">${esc(D.names[i])}</span>${D.gone[i] ? '<span class="v26-hist-gone">Account deleted</span>' : ''}</span>`
      : `<input class="v26-hist-in v26-hist-in-name" type="text" data-k="name" data-i="${i}" value="${esc(D.names[i])}" aria-label="Player ${i + 1} name" maxlength="40" autocomplete="off">`).join('')}</div></section>` : '';
    const err = S.result && !S.result.ok ? `<div class="v26-hist-err" role="alert">${S.result.errors.map((e) => `<div>${esc(e)}</div>`).join('')}</div>` : '';
    const anyGone = D.gone && D.gone.some(Boolean);
    const anyLinked = model.players.some((p, i) => D.locked[i] && !(D.gone && D.gone[i]));
    return `${err}<p class="v26-hist-legend">${anyGone ? 'Rows marked Account deleted belong to a player who deleted their account; their name, scores and seat stay as recorded. ' : ''}${anyLinked ? 'Names with a lock belong to linked accounts and come from their profile. ' : ''}Winner, totals and placements are recalculated when you review.</p>${main}${names}`;
  }
  function editFoot() {
    return `<button type="button" class="v26-hist-btn v26-hist-btn-ghost" data-act="cancel">Cancel</button><button type="button" class="v26-hist-btn v26-hist-btn-primary" data-act="review">${IC.check}<span>Review changes</span></button>`;
  }
  function buildEdits(model) {
    const D = S.draft, gk = model.gameKey, edits = {};
    const players = [];
    model.players.forEach((p, i) => { if (!D.locked[i] && String(D.names[i]).trim() !== p.name) players.push({ index: i, name: D.names[i] }); });
    if (gk === 'spoons') {
      const was = model.players.filter((p) => p.eliminatedRound != null).sort((a, b) => a.eliminatedRound - b.eliminatedRound).map((p) => p.name);
      const now = D.order.slice(0, D.order.length - 1);
      // names in the order list follow renames by index
      const ren = now.map((nm) => { const i = model.players.findIndex((p) => p.name === nm); return i >= 0 ? model.players[i].name : nm; });
      if (ren.join('\u0001') !== was.join('\u0001')) edits.eliminationOrder = ren;
    } else if (model.mode === 'rounds' && !(gk === 'catan' && model.categories)) {
      const rounds = [];
      D.rounds.forEach((r) => {
        const orig = model.rounds.find((x) => x.index === r.index);
        if (D.del[r.index]) { rounds.push({ index: r.index, delete: true }); return; }
        if (r.entries) { const o = entriesFor(model, S.data.record, orig); if (JSON.stringify(o) !== JSON.stringify(r.entries)) rounds.push({ index: r.index, entries: r.entries }); return; }
        if (r.deltas.some((v, i) => num(v) !== num(orig.deltas[i]))) rounds.push({ index: r.index, deltas: r.deltas.map(num) });
      });
      // card games: a deleted hand with entry edits elsewhere still needs every remaining hand replayed
      if (rounds.length) edits.rounds = rounds;
      if (D.add.length) edits.addRounds = D.add.map((a) => ({ deltas: a.map(num) }));
    } else if (model.categories && model.categories.length) {
      const cats = [];
      const orig = {}; model.categories.forEach((c) => { orig[c.key] = c.values; });
      if (gk === '7wonders') orig.coins = model.players.map((p, i) => num(((S.data.record.players[i] || {}).scores || {}).treasury));
      Object.keys(D.cats).forEach((k) => {
        if (gk === '7wonders' && k === 'treasury') return;
        const key = gk === '7wonders' && k === 'science' ? 'science.override' : k;
        D.cats[k].forEach((v, i) => { if (num(v) !== num((orig[k] || [])[i])) cats.push({ index: i, key, value: num(v) }); });
      });
      if (cats.length) edits.categories = cats;
    } else {
      model.players.forEach((p, i) => { if (num(D.scores[i]) !== num(p.score)) { const e = players.find((x) => x.index === i); if (e) e.score = num(D.scores[i]); else players.push({ index: i, score: num(D.scores[i]) }); } });
    }
    if (players.length) edits.players = players;
    return edits;
  }
  function review() {
    const model = TOOLS.describe(S.data.record);
    const edits = buildEdits(model);
    if (!Object.keys(edits).length) { S.result = { ok: false, errors: ['Nothing has changed yet.'], warnings: [], changes: [] }; render(); return; }
    let res;
    try { res = TOOLS.recompute(S.data.record, edits, { user: ADAPTER.user() || undefined, enforcePermission: !!ADAPTER.user() }); }
    catch (e) { res = { ok: false, errors: ['These changes could not be applied.'], warnings: [], changes: [] }; }
    S.result = res; S.edits = edits;
    if (!res || !res.ok) { S.mode = 'edit'; render(); return; }
    S.mode = 'review'; S.msg = ''; render();
  }
  function reviewBody(model) {
    const res = S.result, after = TOOLS.describe(res.record);
    const rows = model.players.map((p, i) => {
      const a = after.players[i];
      const isSp = model.gameKey === 'spoons';
      const was = isSp ? (p.eliminatedRound != null ? 'Out R' + p.eliminatedRound : 'Winner') : p.score;
      const now = isSp ? (a.eliminatedRound != null ? 'Out R' + a.eliminatedRound : 'Winner') : a.score;
      const changed = String(was) !== String(now) || p.place !== a.place || p.name !== a.name;
      return `<tr class="${changed ? 'is-changed' : ''}"><th scope="row" class="v26-hist-sticky">${a.name !== p.name ? `<span class="v26-hist-was">${esc(p.name)}</span> ` : ''}<span class="v26-hist-pname">${esc(a.name)}</span></th>
        <td>${String(was) !== String(now) ? `<span class="v26-hist-was">${esc(was)}</span> ${esc(now)}` : esc(now)}</td><td>${p.place !== a.place ? `<span class="v26-hist-was">${ordinal(p.place)}</span> ` : ''}${ordinal(a.place)}</td></tr>`;
    }).join('');
    const winChanged = model.winner !== after.winner;
    const msg = S.msg ? `<div class="v26-hist-err" role="alert">${S.msg}</div>` : '';
    const nRounds = (res.changes || []).filter((c) => /^(round|entries|delround|addround|adjustment)/.test(c)).length;
    const nCats = (res.changes || []).filter((c) => /^cat:/.test(c)).length;
    const lines = [];
    if (nRounds) lines.push(nRounds + ' round ' + (nRounds === 1 ? 'change' : 'changes'));
    if (nCats) lines.push(nCats + ' category ' + (nCats === 1 ? 'change' : 'changes'));
    if ((res.changes || []).some((c) => /^rename/.test(c))) lines.push('player renamed');
    if ((res.changes || []).includes('eliminations')) lines.push('elimination order changed');
    return `${msg}<div class="v26-hist-winner${winChanged ? ' is-changed' : ''}" data-winner="${esc(after.winner)}">${IC.crown}<div><div class="v26-hist-winner-k">${winChanged ? 'New winner' : 'Winner unchanged'}</div><div class="v26-hist-winner-v">${winChanged ? `<span class="v26-hist-was">${esc(model.winner || 'None')}</span> ` : ''}${esc(after.winner || 'None')}</div></div></div>
      ${lines.length ? `<p class="v26-hist-legend">${esc(lines.join(', '))}.</p>` : ''}
      ${(res.warnings || []).length ? `<div class="v26-hist-note" role="note">${IC.info}<span>${res.warnings.map(esc).join(' ')}</span></div>` : ''}
      <section class="v26-hist-sec"><div class="v26-hist-sec-h"><h3>Totals after your changes</h3></div>
      <div class="v26-hist-scroll" tabindex="0" role="region" aria-label="Change summary"><table class="v26-hist-table v26-hist-table-sum"><thead><tr><th scope="col" class="v26-hist-sticky">Player</th><th scope="col">${model.gameKey === 'spoons' ? 'Result' : 'Score'}</th><th scope="col">Place</th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  function reviewFoot() {
    const busy = S.busy;
    if (S.conflict) return `<button type="button" class="v26-hist-btn v26-hist-btn-ghost" data-act="cancel">Discard</button><button type="button" class="v26-hist-btn v26-hist-btn-primary" data-act="reload">${IC.refresh}<span>Reload</span></button>`;
    return `<button type="button" class="v26-hist-btn v26-hist-btn-ghost" data-act="backedit"${busy ? ' disabled' : ''}>Keep editing</button><button type="button" class="v26-hist-btn v26-hist-btn-primary" data-act="save"${busy ? ' disabled aria-busy="true"' : ''}>${IC.check}<span>${busy ? 'Saving...' : 'Save changes'}</span></button>`;
  }
  // Keep the device copy in step with the server after an edit (and flag it edited so no re-share can revert it)
  function syncLocal(localId, game, fallbackRec) {
    const cur = ADAPTER.local(localId); if (!cur) return false;
    const payload = game && game.payload && typeof game.payload === 'object' ? game.payload : stripUi(fallbackRec || {});
    const next = { ...cur, ...clone(payload), id: cur.id };
    ['type', 'version', 'startTime', 'endTime', 'groupId', 'groupName'].forEach((k) => { if (cur[k] != null && next[k] == null) next[k] = cur[k]; });
    if (game && game.winner != null) next.winner = game.winner;
    markEdited(next, game && game.edited_at, game && game.edited_by_name);
    next.meta = { ...(next.meta || {}) }; delete next.meta[PENDING]; delete next.meta.v28SyncRefused;
    if (game && game.edited_at) next.meta.v28CloudEditedAt = game.edited_at;
    return ADAPTER.saveLocal(localId, stripUi(next));
  }
  // Writes an edit for the game shown in data. Returns { ok, data?, msg?, conflict?, sync? } (sync: Promise of the cloud sync, v28).
  async function commitEdit(d, rec) {
    if (d.sharedId && (d.source === 'cloud' || !d.localId)) { // no device copy to write -> cloud update (server enforces ownership)
      const edit = cloudEdit(d.original, rec, d.sharedId);
      const r = await ADAPTER.update(d.sharedId, edit, { expectedEditedAt: d.game ? (d.game.edited_at || null) : null });
      if (r.ok) {
        const next = r.game ? fromDetail(r.game, rec) : markEdited({ ...rec }, null, null);
        if (d.localId) syncLocal(d.localId, r.game, rec);
        ADAPTER.refreshSocial();
        return { ok: true, data: { ...d, record: next, original: clone(next), game: r.game || d.game, canEdit: r.game ? !!(r.game.can_edit || r.game.is_owner) : d.canEdit } };
      }
      if (r.conflict) return { ok: false, conflict: true, msg: 'This game was edited elsewhere. Reload to see the latest version, then make your change again.' };
      if (r.forbidden) return { ok: false, msg: 'Only the player who recorded this game can edit it.' };
      if (r.error === 'not_signed_in') return { ok: false, msg: 'Sign in again to save changes.' };
      if (r.error === 'not_found') return { ok: false, msg: 'This game no longer exists.' };
      if (r.error === 'seat_deleted' || r.code === 'seat_deleted') {
        // v29 (Scoring): restore the stored deleted seat and show the server's lock message in view mode
        const RT = global.TallyItRecordTools;
        const back = RT && RT.applyServerLock ? RT.applyServerLock(d.original || d.record, r) : null;
        const restored = (back && back.record) || d.original || d.record;
        return { ok: false, seatDeleted: true, data: { ...d, record: restored, original: clone(restored) },
          msg: (back && back.errors && back.errors[0]) || r.message || 'This seat belongs to a deleted account and cannot be changed.' };
      }
      if (r.error === 'invalid_payload' || r.error === 'invalid_input') return { ok: false, msg: 'These changes could not be saved. Check the numbers and try again.' };
      if (r.tooMany) return { ok: false, msg: 'Too many changes at once. Try again in a moment.' };
      if (r.unavailable) return { ok: false, msg: 'Editing is not available yet.' };
      return { ok: false, msg: 'Could not save right now. Try again in a moment.' };
    }
    const next = markEdited(stripUi(rec), (rec.meta && rec.meta.edited && rec.meta.edited.at) || null, null);
    if (d.sharedId && d.localId) {
      // v28: shared game whose cloud copy has not loaded: keep the edit on this device AND send it to the cloud (pending until it lands)
      const cur = ADAPTER.local(d.localId), prev = pendingOf(cur);
      const base = prev ? (prev.base || null) : ((cur && cur.meta && cur.meta.v28CloudEditedAt) || (d.game && d.game.edited_at) || null);
      next.meta = { ...(next.meta || {}), [PENDING]: { at: new Date().toISOString(), sharedId: String(d.sharedId), base } };
      delete next.meta.v28SyncRefused;
    }
    if (!d.localId || !ADAPTER.saveLocal(d.localId, next)) return { ok: false, msg: 'Could not save this game on this device.' };
    const saved = ADAPTER.local(d.localId) || next;
    const out = { ok: true, data: { ...d, record: clone(saved), original: clone(saved) } };
    if (pendingOf(saved)) {
      out.data.pending = true; out.data.notice = 'Saved on this device. Syncing to the cloud...';
      const lid = d.localId;
      out.sync = syncPending(lid).then((res) => { applySync(lid, res); return res; });
    }
    return out;
  }
  async function save() {
    if (!S || !S.result || !S.result.ok || S.busy) return;
    const d = S.data, rec = S.result.record, id = S.id;
    S.busy = true; S.msg = ''; render();
    const r = await commitEdit(d, rec);
    if (!S || S.id !== id) return;
    S.busy = false;
    const ok = !!r.ok;
    if (ok) { S.data = r.data; S.late = null; if (r.sync) S.sync = r.sync; }
    else {
      // v29: the server refused a change to a deleted account's seat: restore the stored seat and return to view with the message
      if (r.seatDeleted && r.data) { S.data = r.data; S.result = null; S.draft = null; S.mode = 'view'; }
      S.msg = r.msg || 'Could not save right now. Try again in a moment.'; if (r.conflict) S.conflict = true;
    }
    if (ok) { S.mode = 'view'; S.result = null; S.draft = null; S.conflict = false; ADAPTER.refresh(); decorate(); }
    render();
    if (ok) { const t = root.querySelector('.v26-hist-edited'); if (t) t.classList.add('is-fresh'); }
  }

  // ---------------- sheet events ----------------
  function onSheetClick(e) {
    const b = e.target.closest('[data-act]'); if (!b || !root.contains(b) || b.disabled) return;
    const a = b.getAttribute('data-act');
    if (a === 'close') close();
    else if (a === 'edit') { S.msg = ''; startEdit(); }
    else if (a === 'delete') removeGame();
    else if (a === 'cancel') { S.mode = 'view'; S.result = null; S.draft = null; S.conflict = false; S.msg = ''; render(); }
    else if (a === 'review') review();
    else if (a === 'backedit') { S.mode = 'edit'; S.msg = ''; render(); }
    else if (a === 'save') save();
    else if (a === 'reload') reload();
    else if (a === 'addround') { S.draft.add.push(S.draft.names.map(() => 0)); render(); }
    else if (a === 'delnew') { S.draft.add.splice(Number(b.getAttribute('data-a')), 1); render(); }
    else if (a === 'delround') { S.draft.del[Number(b.getAttribute('data-r'))] = true; render(); }
    else if (a === 'up' || a === 'down') {
      const k = Number(b.getAttribute('data-k')), j = a === 'up' ? k - 1 : k + 1, o = S.draft.order;
      if (j < 0 || j >= o.length) return;
      const t = o[k]; o[k] = o[j]; o[j] = t; render();
      const nb = root.querySelector(`[data-act="${a}"][data-k="${j}"]`) || root.querySelector(`[data-k="${j}"] [data-act]`); if (nb) nb.focus();
    }
  }
  function onSheetInput(e) {
    const el = e.target; if (!S || !S.draft || !el.getAttribute) return;
    const k = el.getAttribute('data-k'); if (!k) return;
    const i = Number(el.getAttribute('data-i')), D = S.draft;
    const r = el.hasAttribute('data-r') ? D.rounds.find((x) => x.index === Number(el.getAttribute('data-r'))) : null;
    const v = el.type === 'checkbox' ? el.checked : el.value;
    if (k === 'name') {
      const old = D.names[i]; D.names[i] = v;
      if (D.order) D.order = D.order.map((nm) => (nm === old ? v : nm));
    }
    else if (k === 'delta' && r) r.deltas[i] = v;
    else if (k === 'adddelta') D.add[Number(el.getAttribute('data-a'))][i] = v;
    else if (k === 'bid' && r) r.entries[i].bid = num(v);
    else if (k === 'took' && r) r.entries[i].tricksWon = num(v);
    else if (k === 'hearts' && r) r.entries[i].hearts = num(v);
    else if (k === 'queen' && r) { r.entries[i].queenOfSpades = !!v; if (v) r.entries.forEach((en, j) => { if (j !== i) en.queenOfSpades = false; }); if (e.type === 'change') { root.querySelectorAll(`input[data-k="queen"][data-r="${r.index}"]`).forEach((c) => { c.checked = r.entries[Number(c.getAttribute('data-i'))].queenOfSpades; }); } }
    else if (k === 'cat') { const ck = el.getAttribute('data-ck'); (D.cats[ck] = D.cats[ck] || [])[i] = v; }
    else if (k === 'score') D.scores[i] = v;
  }

  // ---------------- History list integration ----------------
  function decorate() {
    try { syncPendingAll(false); } catch (_) {} // v28: retry pending owner edits on each History load
    const list = doc.getElementById('history-list'); if (!list) return;
    const byId = {}; ADAPTER.entries().forEach((g) => { if (g && g.id != null) byId[String(g.id)] = g; });
    list.querySelectorAll('.history-item').forEach((row) => {
      const id = row.getAttribute('data-game-id') || '';
      const g = byId[id] || null;
      if (!row.classList.contains('v26-hist-row')) {
        row.classList.add('v26-hist-row');
        row.setAttribute('tabindex', '0');
        row.setAttribute('role', 'button');
        const t = row.querySelector('strong');
        row.setAttribute('aria-label', 'Open ' + (t ? t.textContent : 'game') + ' details');
        const foot = doc.createElement('div'); foot.className = 'v26-hist-rowfoot'; foot.innerHTML = `<span class="v26-hist-edchip" hidden>Edited</span><span class="v26-hist-more">Details${IC.chev}</span>`;
        row.appendChild(foot);
      }
      // v29: a shared game whose creator deleted their account is read-only: no Delete on the row
      if (g && creatorDeleted(null, g)) {
        row.classList.add('v26-hist-row-ro');
        row.querySelectorAll('button[aria-label="Delete game"]').forEach((b) => b.remove());
      }
      const chip = row.querySelector('.v26-hist-edchip');
      const ed = g && ((g.meta && g.meta.edited && g.meta.edited.at) || g.edited_at || g.editedAt);
      if (chip) chip.hidden = !ed;
    });
  }
  function onDocClick(e) {
    const row = e.target.closest && e.target.closest('#history-list .history-item');
    if (!row) return;
    if (e.target.closest('button, a, input, select, textarea, label, .v24-link-slot, [role="menu"]')) return;
    const id = row.getAttribute('data-game-id') || row.getAttribute('data-shared-id');
    if (id) open(id, { returnFocus: row });
  }
  function onDocKey(e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = e.target && e.target.classList && e.target.classList.contains('v26-hist-row') ? e.target : null;
    if (!row) return;
    e.preventDefault();
    const id = row.getAttribute('data-game-id') || row.getAttribute('data-shared-id');
    if (id) open(id, { returnFocus: row });
  }
  function init() {
    if (typeof global.addEventListener === 'function') global.addEventListener('online', () => { try { syncPendingAll(true); } catch (_) {} });
    doc.addEventListener('click', onDocClick);
    doc.addEventListener('keydown', onDocKey);
    const list = doc.getElementById('history-list');
    if (list && global.MutationObserver) new MutationObserver(() => decorate()).observe(list, { childList: true });
    decorate();
    // close the sheet if the app navigates away from History underneath it
    global.addEventListener('tallyit:game-edited', (ev) => {
      const det = (ev && ev.detail) || {};
      if (det.game_id && det.game) {
        const e = ADAPTER.entries().find((g) => g && String(g.sharedGameId || '') === String(det.game_id));
        if (e && ADAPTER.local(e.id) && !pendingWins(ADAPTER.local(e.id), det.game)) syncLocal(e.id, det.game, null);
      }
      ADAPTER.refresh();
      if (S && S.mode === 'view' && S.data && S.data.ok && (String(det.game_id || '') === String(S.data.sharedId || '') || String(det.game_id || '') === S.id)) {
        if (det.game && S.data.localId && pendingWins(ADAPTER.local(S.data.localId), det.game)) { /* newer device edit still pending: keep it */ }
        else if (det.game) { const next = fromDetail(det.game, S.data.record); S.data = { ...S.data, record: next, original: clone(next), game: det.game }; render(); }
        else reload();
      }
    });
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true }); else init();

  global.TallyItV26History = {
    open, close, reload, getGame, isOwner, updateGame, decorate, commitEdit, syncPending, syncPendingAll,
    setAdapter(o) { Object.assign(ADAPTER, o || {}); },
    setTools(o) { Object.assign(TOOLS, o || {}); },
    get adapter() { return ADAPTER; }, get tools() { return TOOLS; },
    themes: THEMES,
    _state: () => S
  };
})(typeof window !== 'undefined' ? window : globalThis);
