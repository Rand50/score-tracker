/* TallyIt v30 - game notes + posting (UI, Layout C3). window.TallyItV30
   - Log sheet: optional note (500 characters, counted as code points like the server's char_length; "N left" from 450) + one photo (88px square), and "Log and post" beside "Log game".
     TallyLogSheet.logGame({ posted: true }) logs and posts; logGame() logs privately (the default).
   - History detail: Note section under Winner (photo opens full screen); recorder gets Edit note and the Friends card (Post / Unpost).
     Friends and other players read only ("By <recorder>").
   - History list: muted people mark on posted games, then a camera or note mark, with screen-reader text.
   - Friends: a friend row opens that friend's posted games (F1), pages of 10, read-only detail.
   Gating: every piece above exists only while v30 is live AND the user is signed in. v30 is detected once per user with
   rpc get_game_note(zero uuid): a missing function (PGRST202 / 42883) or no client means "absent", and nothing is added to the page.
   Backend (backend/v30-game-notes): get_game_note, update_game_note, list_friend_games, set_game_posted, get_game_detail.is_posted /
   read_only, games.is_posted / has_note / has_photo, storage bucket game-photos (private, signed URLs, 10 minutes).
   SocialAPI.setGamePosted / getGamePhotoUrl are used when present (backend branch), with the same calls inline otherwise. */
(function (global) {
  'use strict';

  // ---------------- pure helpers (Node tests: v3/tests/v30_notes_tests.js) ----------------
  const NOTE_MAX = 500, NOTE_COUNT_FROM = 450, PHOTO_EDGE = 1600, PHOTO_MAX_BYTES = 1000000, THUMB_EDGE = 176, URL_TTL = 600, URL_SLACK_MS = 15000;
  const ZERO = '00000000-0000-0000-0000-000000000000';
  function fitSize(w, h, max) {
    w = Math.max(1, Math.round(Number(w) || 1)); h = Math.max(1, Math.round(Number(h) || 1)); max = max || PHOTO_EDGE;
    const k = Math.min(1, max / Math.max(w, h));
    return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
  }
  // centre square crop for the 88px (2x = 176) thumbnail
  function cropSquare(w, h) { const s = Math.min(w, h); return { sx: Math.round((w - s) / 2), sy: Math.round((h - s) / 2), s }; }
  // v30 present? true = yes, false = the RPC is missing (not migrated), null = unknown (offline / other error: ask again later)
  function classifyProbe(res) {
    if (!res || typeof res !== 'object') return null;
    const e = res.error;
    if (e) {
      const c = String(e.code || ''), m = String(e.message || '');
      if (c === 'PGRST202' || c === '42883' || /could not find the function|function .* does not exist/i.test(m)) return false;
      return null;
    }
    const d = res.data;
    return d && typeof d === 'object' && Object.prototype.hasOwnProperty.call(d, 'ok') ? true : null;
  }
  function urlFresh(entry, now) { return !!(entry && entry.url && Number(entry.expires_at) - URL_SLACK_MS > (now == null ? Date.now() : now)); }
  // lengths are Unicode code points ([...s].length), like the server's char_length: an emoji counts 1, not 2
  function noteLen(s) { return Array.from(String(s == null ? '' : s)).length; }
  function clampNote(s) { const t = String(s == null ? '' : s).replace(/\r\n?/g, '\n'); return noteLen(t) <= NOTE_MAX ? t : Array.from(t).slice(0, NOTE_MAX).join(''); }
  function noteOut(s) { const t = clampNote(String(s == null ? '' : s).trim()).trim(); return t || null; }
  function countLeft(len) { len = Number(len) || 0; return len < NOTE_COUNT_FROM ? '' : Math.max(0, NOTE_MAX - len) + ' left'; }
  function tooLong(r) { return !!(r && r.ok === false && (r.reason === 'note_too_long' || r.error === 'note_too_long')); }
  // the History status line for a logged game whose post or note did not go through
  function statusText(j) {
    if (!j) return '';
    const what = j.noteHadPhoto ? 'the note and photo weren\u2019t saved' : 'the note wasn\u2019t saved';
    if (j.noteFail && j.failed) return 'Logged, but not posted, and ' + what + '. Notes can be up to ' + NOTE_MAX + ' characters.';
    if (j.noteFail) return (j.posted ? 'Logged and posted' : 'Logged') + ', but ' + what + '. Notes can be up to ' + NOTE_MAX + ' characters; edit it from History.';
    return 'Logged, but not posted. Post it from History when you\u2019re back online.';
  }
  // ---- image encoding contract: ONE place (Backend v30 G1, backend/v30-game-notes eb77681) ----
  // iOS Safari's canvas.toBlob('image/webp') answers null or a PNG. encodeBlob tries WebP, then JPEG, and reports the blob's ACTUAL type;
  // the storage extension and contentType come from that type (extFor), never from what was asked for.
  // Paths: photo {game_id}/{uuid}.webp|.jpg, thumb {game_id}/{NEW uuid}.webp|.jpg (lowercase, never .jpeg or a _thumb suffix, never the photo's
  // path). Content type matches the extension; photo and thumb types are independent. <= 1048576 bytes per object (we stay under 1000000).
  // Order: upload photo, upload thumb (upsert:false), update_game_note. A failed thumb upload sends p_thumb_path:null. On reason 'thumb_path'
  // retry once with null (a client shipped before the SQL is live).
  const PATH_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;
  const ENC_TYPES = ['image/webp', 'image/jpeg'];
  function extFor(type) { return type === 'image/jpeg' ? 'jpg' : 'webp'; }
  async function encodeBlob(toBlobFn, cv, q, types) {
    const order = types || ENC_TYPES;
    for (let i = 0; i < order.length; i++) {
      let b = null; try { b = await toBlobFn(cv, order[i], q); } catch (_) { b = null; }
      if (b && b.type === order[i]) return { blob: b, type: order[i], ext: extFor(order[i]) };
    }
    return null;
  }
  function photoPath(gameId, id, ext) { return String(gameId) + '/' + String(id) + '.' + (ext || 'webp'); }
  // which marks a History card shows; posted first, then photo (camera) or note
  function marksFor(f, opts) {
    const o = opts || {}, out = [];
    if (!f) return out;
    if (f.is_posted && !o.noPosted) out.push('posted');
    if (f.has_photo) out.push('photo'); else if (f.has_note) out.push('note');
    return out;
  }
  function marksAria(m) {
    const a = [];
    if (m.includes('posted')) a.push('Posted to friends.');
    if (m.includes('photo')) a.push('Has a photo' + (m.includes('note') ? ' and note.' : '.'));
    else if (m.includes('note')) a.push('Has a note.');
    return a.join(' ');
  }
  // a summary from list_friend_games -> the History record shape cardHtml / describeRecord read
  function recordFromSummary(x) {
    return {
      id: String(x.game_id), sharedGameId: String(x.game_id), source: 'shared', type: x.game_type || 'other', version: x.version || null,
      endTime: x.ended_at || null, startTime: x.ended_at || null, winner: x.winner_name || null,
      players: (x.players || []).map((p) => ({ name: p.display_name || 'Player', score: Number(p.score) || 0, isWinner: !!p.is_winner })),
      createdBy: x.recorder_id || null, sharedByName: x.recorder_name || null,
      _v30: { is_posted: !!x.is_posted, has_note: !!x.has_note, has_photo: !!x.has_photo, i_played: !!x.i_played }
    };
  }
  const PURE = { fitSize, cropSquare, classifyProbe, urlFresh, noteLen, clampNote, noteOut, extFor, encodeBlob, PATH_RE, countLeft, tooLong, statusText, NOTE_COUNT_FROM, photoPath, marksFor, marksAria, recordFromSummary, NOTE_MAX, PHOTO_EDGE, PHOTO_MAX_BYTES, THUMB_EDGE, URL_TTL };
  if (typeof module !== 'undefined' && module.exports) module.exports = PURE;
  const doc = global.document;
  if (!doc || !doc.createElement) return;

  // ---------------- small utils ----------------
  const $ = (s, r) => (r || doc).querySelector(s);
  const $$ = (s, r) => Array.prototype.slice.call((r || doc).querySelectorAll(s));
  const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  const ENG = () => global.TallyItV26HistoryEngine || null;
  const DET = () => global.TallyItV26History || null;
  const LIST = () => global.TallyItV27HistoryList || null;
  const client = () => global.sb || null;
  const user = () => { const E = ENG(); try { return (E && E.user && E.user()) || null; } catch (_) { return null; } };
  const uuid = () => { try { if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID(); } catch (_) {}
    const b = new Uint8Array(16); (global.crypto || { getRandomValues: (a) => { for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256); return a; } }).getRandomValues(b);
    b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128; const h = Array.prototype.map.call(b, (x) => (x + 256).toString(16).slice(1)).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20); };
  const S = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"';
  const ic = (p, c) => '<svg class="v30-ic' + (c ? ' ' + c : '') + '" ' + S + '>' + p + '</svg>';
  const P = {
    camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
    note: '<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4"/><path d="M9 12h7M9 16h5"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16 14.2a5 5 0 0 1 5.5 5"/>',
    pencil: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/><path d="M13.5 6.5l4 4"/>',
    close: '<path d="M18 6L6 18M6 6l12 12"/>',
    swap: '<path d="M4 12a8 8 0 0 1 14-5.3L20 9"/><path d="M20 4v5h-5"/><path d="M20 12a8 8 0 0 1-14 5.3L4 15"/><path d="M4 20v-5h5"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    check: '<circle cx="12" cy="12" r="9"/><polyline points="8.5 12.5 11 15 15.5 9.5"/>',
    chev: '<path d="M9 6l6 6-6 6"/>', back: '<path d="M15 6l-6 6 6 6"/>'
  };
  const HINT = 'Posted: friends see date, players, scores, note and photo.';
  const POSTED_SUB = 'Friends of every player see the date, players, scores, note and photo.';
  const PRIVATE_SUB = 'Only the players can see this game.';
  const POST_FAILED = 'Logged, but not posted. Post it from History when you\u2019re back online.';
  const PH = {
    catan: 'Longest Road swings, the 7 that never came', qwirkle: 'Best line of the game, the Qwirkle nobody saw coming', hearts: 'Who shot the moon, who kept the queen',
    flip7: 'Who busted, who flipped seven', '7wonders': 'Which wonders, who went science', carcassonne: 'Biggest city, the farmer fight', ohhell: 'The bids nobody made',
    nertz: 'Fastest hand, who went out first', rummikub: 'Who went out, who held the jokers', spoons: 'Who missed the spoon', other: 'What you played and how it went'
  };
  const warn = (msg, x) => { try { if (global.console && global.console.warn) global.console.warn('[TallyIt v30] ' + msg, x == null ? '' : x); } catch (_) {} };

  // ---------------- gating: v30 live + signed in ----------------
  let AV = null, AVuid = null, probing = null;
  function on() { const u = user(); return AV === true && !!u && AVuid === u.id && !!client(); }
  function setAv(v, uid) {
    const was = on(); AV = v; AVuid = uid;
    doc.documentElement.classList.toggle('tt-v30', on());
    if (was !== on()) refreshAll();
    LISTENERS.forEach((f) => { try { f(on()); } catch (e) { warn('listener', e); } });
  }
  const LISTENERS = [];
  function probe(force) {
    const u = user(), c = client();
    if (!u || !c || typeof c.rpc !== 'function') { if (AV !== false || AVuid !== null) setAv(false, null); return Promise.resolve(false); }
    if (!force && AVuid === u.id && AV !== null) return Promise.resolve(AV);
    if (probing) return probing;
    probing = (async () => {
      let r = null; try { r = await c.rpc('get_game_note', { p_game_id: ZERO }); } catch (_) { r = null; }
      const v = classifyProbe(r); probing = null;
      if (v === null) { setAv(false, null); return false; } // unknown (offline): stay off, ask again at the next entry point
      setAv(v, u.id); return v;
    })();
    return probing;
  }
  function check() { const u = user(); if (!u) { if (AV !== false || AVuid !== null) setAv(false, null); return; } if (AVuid !== u.id || AV === null) probe(); }
  function refreshAll() {
    try { syncLogSheet(); } catch (_) {}
    try { decorateFriends(); } catch (_) {}
    try { const E = ENG(); if (E && E.refresh) E.refresh(); } catch (_) {}
    try { redecorateDetail(); } catch (_) {}
    if (!on()) { closeEdit(); closeViewer(); closeFriendSheet(); }
  }

  // ---------------- backend calls ----------------
  const NOTES = new Map();   // shared game id -> { at, data }   (get_game_note answer)
  const FLAGS = new Map();   // shared game id -> { is_posted, has_note, has_photo }
  const URLS = new Map();    // storage path -> { url, expires_at } (never past expires_at)
  async function rpc(fn, args) {
    const c = client(); if (!c) return { ok: false, error: 'offline', retry: true };
    try {
      const { data, error } = await c.rpc(fn, args);
      if (error) return { ok: false, error: error.message || 'error', code: error.code, retry: true };
      return data && typeof data === 'object' ? data : { ok: false, error: 'empty' };
    } catch (e) { return { ok: false, error: (e && e.message) || 'offline', retry: true }; }
  }
  const TERMINAL = ['not_found', 'forbidden', 'invalid_input', 'not_signed_in'];
  async function setPosted(sid, posted) {
    const A = global.SocialAPI;
    if (A && typeof A.setGamePosted === 'function') { try { return await A.setGamePosted(sid, posted); } catch (e) { return { ok: false, error: 'offline', retry: true }; } }
    const r = await rpc('set_game_posted', { p_game_id: sid, p_posted: !!posted });
    if (r && r.ok === false && TERMINAL.includes(r.error)) r.terminal = true;
    return r;
  }
  async function photoUrl(path) {
    if (!path) return null;
    const hit = URLS.get(path); if (urlFresh(hit)) return hit.url;
    URLS.delete(path);
    const A = global.SocialAPI; let r = null;
    if (A && typeof A.getGamePhotoUrl === 'function') { try { r = await A.getGamePhotoUrl(path, URL_TTL); } catch (_) { r = null; } }
    else {
      const c = client();
      try {
        const { data, error } = await c.storage.from('game-photos').createSignedUrl(path, URL_TTL);
        r = error || !data || !data.signedUrl ? { ok: false } : { ok: true, url: data.signedUrl, expires_at: Date.now() + URL_TTL * 1000 };
      } catch (_) { r = null; }
    }
    if (!r || !r.ok || !r.url) return null;
    URLS.set(path, { url: r.url, expires_at: Number(r.expires_at) || Date.now() + URL_TTL * 1000 });
    return r.url;
  }
  async function loadNote(sid, force) {
    const hit = NOTES.get(sid);
    if (hit && !force && Date.now() - hit.at < 30000) return hit.data;
    const r = await rpc('get_game_note', { p_game_id: sid });
    if (r && r.ok) {
      NOTES.set(sid, { at: Date.now(), data: r });
      const f = FLAGS.get(sid) || {}; f.has_note = !!r.note; f.has_photo = !!r.photo_path; if (r.game && typeof r.game.is_posted === 'boolean') f.is_posted = r.game.is_posted; FLAGS.set(sid, f);
      return r;
    }
    if (r && r.error === 'not_found') { NOTES.set(sid, { at: Date.now(), data: null }); return null; }
    return hit ? hit.data : null;
  }
  async function uploadPhoto(sid, ph) {
    const c = client(); if (!c || !c.storage) return { ok: false, error: 'offline', retry: true };
    const ext = extFor(ph.type), tType = ph.thumb ? (ph.thumbType || 'image/webp') : null;
    const path = photoPath(sid, uuid(), ext); let thumb = ph.thumb ? photoPath(sid, uuid(), extFor(tType)) : null;
    if (thumb === path) thumb = photoPath(sid, uuid(), extFor(tType)); // never the photo's own path
    try {
      const a = await c.storage.from('game-photos').upload(path, ph.blob, { contentType: ph.type, upsert: false, cacheControl: '3600' });
      if (a && a.error) return { ok: false, error: a.error.message || 'upload', retry: true };
      if (thumb) {
        const b = await c.storage.from('game-photos').upload(thumb, ph.thumb, { contentType: tType, upsert: false, cacheControl: '3600' });
        if (b && b.error) return { ok: true, path, thumb: null };
      }
      return { ok: true, path, thumb };
    } catch (e) { return { ok: false, error: (e && e.message) || 'offline', retry: true }; }
  }
  // note: string|null; photo: {blob,type,thumb} new | {keep:{photo_path,thumb_path}} | null (none / removed)
  async function saveNote(sid, note, photo, expectedAt) {
    let pathA = null, thumbA = null;
    if (note && noteLen(note) > NOTE_MAX) return { ok: false, error: 'invalid_input', reason: 'note_too_long', message: 'Notes can be up to ' + NOTE_MAX + ' characters.' }; // before any upload
    if (photo && photo.blob) { const u = await uploadPhoto(sid, photo); if (!u.ok) return u; pathA = u.path; thumbA = u.thumb; }
    else if (photo && photo.keep) { pathA = photo.keep.photo_path || null; thumbA = photo.keep.thumb_path || null; } // always resend the current photo so it is not cleared
    const send = (th) => rpc('update_game_note', { p_game_id: sid, p_note: note, p_photo_path: pathA, p_expected_updated_at: expectedAt || null, p_thumb_path: th });
    let r = await send(thumbA);
    // reason 'thumb_path' (Backend contract; also a client shipped before the SQL is live): the photo and the note must still save, so retry
    // once without the thumbnail (the UI falls back to the photo) and drop the orphan object.
    if (thumbA && r && r.ok === false && r.error === 'invalid_input' && r.reason === 'thumb_path') {
      try { const c = client(); if (c && c.storage) c.storage.from('game-photos').remove([thumbA]).catch(() => {}); } catch (_) {}
      thumbA = null; r = await send(null);
    }
    if (r && r.ok) { NOTES.delete(sid); const f = FLAGS.get(sid) || {}; f.has_note = !!r.note; f.has_photo = !!r.photo_path; FLAGS.set(sid, f); }
    return r;
  }

  // ---------------- image: re-encode (drops EXIF), <= 1600px, < 1 MB, webp (jpeg where webp encode is missing: photo and thumbnail) ----------------
  function toBlob(cv, type, q) { return new Promise((res) => { try { cv.toBlob((b) => res(b), type, q); } catch (_) { res(null); } }); }
  async function decode(file) {
    if (global.createImageBitmap) { try { return await global.createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (_) {} }
    return await new Promise((res, rej) => { const u = URL.createObjectURL(file); const im = new Image(); im.onload = () => { res(im); setTimeout(() => URL.revokeObjectURL(u), 0); }; im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('decode')); }; im.src = u; });
  }
  async function processImage(file) {
    const src = await decode(file);
    const W = src.width || src.naturalWidth, H = src.height || src.naturalHeight;
    if (!W || !H) throw new Error('decode');
    let size = fitSize(W, H, PHOTO_EDGE), blob = null, type = 'image/webp';
    for (let pass = 0; pass < 4 && !blob; pass++) {
      const cv = doc.createElement('canvas'); cv.width = size.w; cv.height = size.h;
      cv.getContext('2d').drawImage(src, 0, 0, size.w, size.h);
      for (const q of [0.85, 0.75, 0.65, 0.5]) {
        const e = await encodeBlob(toBlob, cv, q); // WebP, else JPEG (iOS Safari answers null / PNG for WebP)
        if (e && e.blob.size < PHOTO_MAX_BYTES) { blob = e.blob; type = e.type; break; }
      }
      if (!blob) size = { w: Math.max(1, Math.round(size.w * 0.8)), h: Math.max(1, Math.round(size.h * 0.8)) };
    }
    if (!blob) throw new Error('too_big');
    const c = cropSquare(W, H), tv = doc.createElement('canvas'); tv.width = THUMB_EDGE; tv.height = THUMB_EDGE;
    tv.getContext('2d').drawImage(src, c.sx, c.sy, c.s, c.s, 0, 0, THUMB_EDGE, THUMB_EDGE);
    const te = await encodeBlob(toBlob, tv, 0.8); // thumbnail: WebP, else JPEG (extension follows the actual type, see the contract note above)
    try { if (src.close) src.close(); } catch (_) {}
    return { blob, type, thumb: te ? te.blob : null, thumbType: te ? te.type : null, w: size.w, h: size.h };
  }

  // ---------------- shared fields component (Log sheet + Edit note sheet) ----------------
  function fieldsHtml(k) {
    return '<div class="v30-fields" data-v30-fields="' + k + '"><div class="v30-row">' +
      '<button type="button" class="v30-ph v30-add" data-v30-act="pick" aria-label="Add photo from camera or library">' + ic(P.camera) + '<span>Add photo</span></button>' +
      '<div class="v30-ph v30-prev" hidden><img alt="Photo attached"></div>' +
      '<textarea class="v30-note" id="v30-' + k + '-note" rows="3" data-max="' + NOTE_MAX + '" aria-label="Note, optional" aria-describedby="v30-' + k + '-count" placeholder="Note, optional"></textarea></div>' +
      '<p class="v30-count" id="v30-' + k + '-count" aria-live="polite" hidden></p>' +
      '<div class="v30-under" hidden><button type="button" class="v30-tbtn" data-v30-act="pick" aria-label="Replace photo">' + ic(P.swap) + 'Replace</button>' +
      '<button type="button" class="v30-tbtn" data-v30-act="remove" aria-label="Remove photo">' + ic(P.trash) + 'Remove</button></div>' +
      '<p class="v30-err" role="status" hidden></p>' +
      '<input type="file" class="v30-file" accept="image/*" tabindex="-1" aria-hidden="true"></div>';
  }
  function Fields(root) {
    const st = { photo: null, keep: null, keepUrl: '', removed: false, objUrl: '', busy: false };
    const ta = $('.v30-note', root), cnt = $('.v30-count', root), add = $('.v30-add', root), prev = $('.v30-prev', root), img = $('img', prev), under = $('.v30-under', root), err = $('.v30-err', root), file = $('.v30-file', root);
    // no maxlength attribute (it counts UTF-16 units, so 250 emoji would fill it): cut to 500 code points on input / paste
    function cap() {
      if (noteLen(ta.value) <= NOTE_MAX) return;
      const at = ta.selectionStart, v = clampNote(ta.value); ta.value = v;
      try { const c = Math.min(at == null ? v.length : at, v.length); ta.setSelectionRange(c, c); } catch (_) {}
    }
    function grow() {
      cap();
      ta.style.height = '88px'; if (ta.value) ta.style.height = Math.max(88, Math.min(200, ta.scrollHeight + 3)) + 'px';
      const t = countLeft(noteLen(ta.value)); if (cnt) { if (cnt.textContent !== t) cnt.textContent = t; cnt.hidden = !t; }
    }
    function show() {
      const has = !!(st.photo || (st.keep && !st.removed));
      add.hidden = has; prev.hidden = !has; under.hidden = !has;
      if (st.photo) img.src = st.objUrl; else if (has) img.src = st.keepUrl || ''; else img.removeAttribute('src');
    }
    function msg(t) { err.textContent = t || ''; err.hidden = !t; }
    function reset(o) {
      const x = o || {};
      if (st.objUrl) { try { URL.revokeObjectURL(st.objUrl); } catch (_) {} }
      st.photo = null; st.objUrl = ''; st.removed = false; st.keep = x.keep || null; st.keepUrl = x.keepUrl || '';
      ta.value = clampNote(x.note || ''); ta.placeholder = 'Note, optional. ' + (PH[x.game] || PH.other); msg(''); file.value = ''; show(); grow();
    }
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-v30-act]'); if (!b || !root.contains(b)) return;
      const a = b.getAttribute('data-v30-act');
      if (a === 'pick') { if (!st.busy) file.click(); }
      else if (a === 'remove') { if (st.objUrl) { try { URL.revokeObjectURL(st.objUrl); } catch (_) {} } st.photo = null; st.objUrl = ''; st.removed = true; show(); try { add.focus(); } catch (_) {} }
    });
    ta.addEventListener('input', grow);
    file.addEventListener('change', async () => {
      const f = file.files && file.files[0]; file.value = ''; if (!f) return;
      st.busy = true; add.setAttribute('aria-busy', 'true'); msg('');
      try {
        const ph = await processImage(f);
        if (st.objUrl) { try { URL.revokeObjectURL(st.objUrl); } catch (_) {} }
        st.photo = ph; st.objUrl = URL.createObjectURL(ph.blob); st.removed = true; show();
      } catch (e) { msg(e && e.message === 'too_big' ? 'That photo is too large. Try another one.' : 'That photo can\u2019t be read. Try a JPEG or PNG.'); }
      st.busy = false; add.removeAttribute('aria-busy');
    });
    return {
      reset, msg, grow,
      note: () => noteOut(ta.value),
      // what to send: new photo, the kept one, or nothing
      photo: () => (st.photo ? st.photo : (st.keep && !st.removed ? { keep: st.keep } : null)),
      changedPhoto: () => !!st.photo || (!!st.keep && st.removed),
      busy: () => st.busy, el: root, ta
    };
  }

  // ---------------- Log sheet ----------------
  let LOG = null; // Fields of the Log sheet
  let INTENT = null; // { at, posted, note, photo }
  const curGame = () => { const T = global.ScoreTracker; try { const s = T && T.getState && T.getState(); return (s && s.currentGame) || null; } catch (_) { return null; } };
  const gk = (g) => { const t = String((g && g.type) || 'other'); return t === 'custom' ? 'other' : t; };
  function ensureLog() {
    const m = doc.getElementById('v21-end-game-modal'); if (!m) return null;
    if (!$('[data-v30-fields="log"]', m)) {
      const head = $('.v21-modal-head', m), acts = $('.v21-sheet-actions', m), save = doc.getElementById('btn-v21-end-save');
      if (!head || !acts || !save) return null;
      head.insertAdjacentHTML('afterend', fieldsHtml('log'));
      LOG = Fields($('[data-v30-fields="log"]', m));
      const pair = doc.createElement('div'); pair.className = 'v30-pair';
      pair.innerHTML = '<button type="button" id="btn-v30-log-post" class="v30-post" aria-describedby="v30-log-hint">' + ic(P.people) + '<span>Log and post</span></button>';
      acts.insertBefore(pair, save); pair.appendChild(save);
      pair.insertAdjacentHTML('afterend', '<p class="v30-hint" id="v30-log-hint">' + HINT + '</p>');
      doc.getElementById('btn-v30-log-post').addEventListener('click', logAndPost);
      save.addEventListener('click', () => beforeLog({ posted: false }), true);
    }
    return m;
  }
  function syncLogSheet() {
    const m = doc.getElementById('v21-end-game-modal'); if (!m) return;
    const live = on();
    if (live) ensureLog();
    m.classList.toggle('v30-ls', live); m.classList.toggle('v30-can-post', live);
    const f = $('[data-v30-fields="log"]', m); if (f) f.hidden = !live;
    if (!live) { const p = $('.v30-pair', m); if (p) p.style.display = ''; }
  }
  function onLogOpen() {
    check(); syncLogSheet();
    if (!on() || !LOG) return;
    const b = doc.getElementById('btn-v30-log-post'), save = doc.getElementById('btn-v21-end-save');
    if (b) { b.disabled = false; b.removeAttribute('aria-busy'); $('span', b).textContent = 'Log and post'; }
    if (save) save.disabled = false;
    LOG.reset({ game: gk(curGame()) });
  }
  function beforeLog(opts) {
    const posted = !!(opts && opts.posted) && on();
    if (!on() || !LOG) { INTENT = null; return; }
    if (INTENT && Date.now() - INTENT.at < 1500 && INTENT.posted && !posted) return; // the plain click capture after Log and post
    INTENT = { at: Date.now(), posted, note: LOG.note(), photo: LOG.photo(), game: curGame() ? String(curGame().id || '') : '' };
  }
  function logAndPost() {
    const b = doc.getElementById('btn-v30-log-post'), save = doc.getElementById('btn-v21-end-save');
    if (LOG && LOG.busy()) return;
    if (b) { b.disabled = true; b.setAttribute('aria-busy', 'true'); $('span', b).textContent = 'Posting\u2026'; }
    if (save) save.disabled = true;
    beforeLog({ posted: true });
    const H = global.TallyItV28Hooks, L = global.TallyLogSheet;
    if (H && H.logGame) return H.logGame({ posted: true });
    if (L && L.logGame) return L.logGame({ posted: true });
    return null;
  }

  // after the shared save: post (if asked) and attach the note / photo; offline -> pending, retried later
  const PKEY = 'tt_v30_pending';
  const pend = { all() { try { return JSON.parse(global.localStorage.getItem(PKEY) || '{}') || {}; } catch (_) { return {}; } },
    put(id, v) { const a = pend.all(); if (v) a[id] = v; else delete a[id]; try { global.localStorage.setItem(PKEY, JSON.stringify(a)); } catch (_) {} } };
  const PHOTOS = new Map(); // local id -> photo (kept in memory for this session's retries)
  function wrapSave() {
    const A = global.SocialAPI; if (!A || typeof A.saveSharedGame !== 'function' || A.saveSharedGame.__v30) return;
    const orig = A.saveSharedGame;
    const w = async function (game, options) {
      const it = INTENT && Date.now() - INTENT.at < 20000 ? INTENT : null;
      if (it) INTENT = null;
      const opt = Object.assign({}, options || {}); if (it && it.posted) opt.posted = true;
      const r = await orig.call(this, game, opt);
      if (it) { try { await afterSave(game, r, it); } catch (e) { warn('after save failed', e && e.message); } }
      return r;
    };
    w.__v30 = true; A.saveSharedGame = w;
  }
  async function afterSave(game, r, it) {
    const localId = String((game && (game.client_game_id || game.id)) || it.game || '');
    const sid = r && r.ok && !r.isFallback && r.game && r.game.id ? String(r.game.id) : '';
    // r.posted_pending (the adapter saved without is_posted because v30 is not on the server) never counts as posted: the job stays queued
    const job = { localId, sid, posted: !!it.posted, postedDone: !!(r && r.game && r.game.is_posted === true && !r.posted_pending), note: it.note, hasPhoto: !!(it.photo && it.photo.blob), noteDone: !(it.note || (it.photo && it.photo.blob)), at: Date.now(), tries: 0 };
    if (it.photo && it.photo.blob) PHOTOS.set(localId, it.photo);
    // the adapter already posted it (is_posted sent with the save): the History card must show the posted mark without waiting for a flags fetch
    if (sid && job.postedDone && job.posted) { const f = FLAGS.get(sid) || {}; f.is_posted = true; FLAGS.set(sid, f); }
    await runJob(job);
  }
  // one run per game at a time: the History-load sweep, the online event and the v28 retry loop can all ask for a retry together
  const RUNNING = new Map();
  function runJob(job) {
    const key = String(job.localId || job.sid || '');
    if (key && RUNNING.has(key)) return RUNNING.get(key);
    const p = runJobOnce(job);
    if (key) { RUNNING.set(key, p); const done = () => { if (RUNNING.get(key) === p) RUNNING.delete(key); }; p.then(done, done); }
    return p;
  }
  async function runJobOnce(job) {
    if (!job.sid) { const e = (ENG() && ENG().entries ? ENG().entries() : []).find((g) => g && String(g.id || '') === job.localId && g.sharedGameId); if (e) job.sid = String(e.sharedGameId); }
    if (job.sid) {
      if (job.posted && !job.postedDone) {
        const p = await setPosted(job.sid, true);
        if (p && p.ok) { job.postedDone = true; const f = FLAGS.get(job.sid) || {}; f.is_posted = true; FLAGS.set(job.sid, f); }
        else if (p && (p.terminal || TERMINAL.includes(p.error))) { job.failed = true; job.postedDone = true; }
      }
      if (!job.noteDone) {
        const ph = PHOTOS.get(job.localId) || null;
        if (job.hasPhoto && !ph) job.hasPhoto = false; // the photo bytes were only kept for this session
        const s = await saveNote(job.sid, job.note, ph, null);
        if (s && s.ok) { job.noteDone = true; PHOTOS.delete(job.localId); }
        else if (tooLong(s)) { job.noteDone = true; job.noteFail = 'too_long'; job.noteHadPhoto = !!ph; PHOTOS.delete(job.localId); }
        else if (s && TERMINAL.includes(s.error)) job.noteDone = true;
      }
    }
    job.tries++;
    const done = (!job.posted || job.postedDone) && job.noteDone;
    if (!done && (job.tries >= 6 || Date.now() - job.at > 86400000)) { if (job.posted && !job.postedDone) job.failed = true; job.postedDone = true; job.noteDone = true; }
    const keep = job.failed || !!job.noteFail || !((!job.posted || job.postedDone) && job.noteDone);
    pend.put(job.localId, keep ? job : null);
    if (job.sid) { NOTES.delete(job.sid); }
    try { const E = ENG(); if (E && E.refresh) E.refresh(); } catch (_) {}
    redecorateDetail();
    return job;
  }
  let lastRetry = 0;
  function retryPending(force) {
    if (!on()) return; if (!force && Date.now() - lastRetry < 20000) return; lastRetry = Date.now();
    const a = pend.all(); Object.keys(a).forEach((k) => { const j = a[k]; if (j && !j.failed && !j.noteFail) runJob(j).catch(() => {}); });
  }
  function failedFor(sid, localId, key) { const a = pend.all(); return Object.keys(a).map((k) => a[k]).find((j) => j && j[key || 'failed'] && ((sid && j.sid === sid) || (localId && j.localId === localId))) || null; }

  // ---------------- History list marks ----------------
  let flagTimer = null; const flagWant = new Set(); let F1_RENDER = false, NO_MARKS = false;
  function cardMarks(g, sid) {
    if (NO_MARKS) return null; // the Friends Feed shows the note and photo themselves, so no marks
    if (!on()) { check(); return null; }
    let f = null;
    if (g && g._v30) f = g._v30;
    else if (sid) { f = FLAGS.get(String(sid)) || null; if (!f) wantFlags(String(sid)); }
    const m = marksFor(f, { noPosted: F1_RENDER });
    if (!m.length) return null;
    const html = m.map((k) => '<span class="v30-mk v30-mk-' + k + '" aria-hidden="true"><svg ' + S + '>' + (k === 'posted' ? P.people : k === 'photo' ? P.camera : P.note) + '</svg></span>').join('');
    return { html, aria: marksAria(m) };
  }
  function wantFlags(sid) { flagWant.add(sid); if (!flagTimer) flagTimer = setTimeout(fetchFlags, 60); }
  async function fetchFlags() {
    flagTimer = null; const ids = Array.from(flagWant).filter((x) => /^[0-9a-f-]{36}$/i.test(x)); flagWant.clear(); const c = client();
    ids.forEach((id) => { if (!FLAGS.has(id)) FLAGS.set(id, {}); });
    if (!ids.length || !c || !on()) return;
    let changed = false;
    for (let i = 0; i < ids.length; i += 100) {
      try {
        const { data, error } = await c.from('games').select('id,is_posted,has_note,has_photo').in('id', ids.slice(i, i + 100));
        if (error || !Array.isArray(data)) continue;
        data.forEach((row) => { const f = { is_posted: !!row.is_posted, has_note: !!row.has_note, has_photo: !!row.has_photo }; const o = FLAGS.get(String(row.id)) || {};
          if (o.is_posted !== f.is_posted || o.has_note !== f.has_note || o.has_photo !== f.has_photo) changed = true; FLAGS.set(String(row.id), f); });
      } catch (_) {}
    }
    if (changed) { try { const E = ENG(); if (E && E.refresh) E.refresh(); } catch (_) {} }
  }
  // the one status line for a post that could not go through (the sheet has already closed)
  function syncStatus() {
    const list = doc.getElementById('history-list'); if (!list || !list.parentNode) return;
    let p = doc.getElementById('v30-status');
    const a = pend.all(), bad = on() ? Object.keys(a).map((k) => a[k]).find((j) => j && ((j.failed && !j.seen) || (j.noteFail && !j.noteSeen))) : null;
    if (!bad) { if (p) p.hidden = true; return; }
    if (!p) { p = doc.createElement('p'); p.id = 'v30-status'; p.className = 'v30-status'; p.setAttribute('role', 'status'); list.parentNode.insertBefore(p, list); }
    p.textContent = statusText(bad); p.hidden = false;
  }

  // ---------------- History detail ----------------
  let lastDet = null; // { root, d }
  function sidOf(d) { return String((d && (d.sharedId || (d.record && d.record.sharedGameId))) || ''); }
  function roleOf(d, n) {
    const g = d && d.game;
    if (n && n.can_edit) return 'recorder';
    if (g && (g.viewer === 'recorder' || (g.read_only === false && g.can_edit))) return 'recorder';
    if (g && g.viewer === 'friend') return 'friend';
    return 'player';
  }
  function decorateDetail(root, d) {
    if (!root) return;
    lastDet = { root, d };
    $$('[data-v30]', root).forEach((x) => x.remove());
    if (!on()) { check(); return; }
    const sid = sidOf(d); if (!sid || !d || !d.ok) return;
    root.setAttribute('data-v30-sid', sid);
    const hit = NOTES.get(sid);
    if (!hit || Date.now() - hit.at > 30000) {
      loadNote(sid).then(() => { if (lastDet && lastDet.root === root && root.getAttribute('data-v30-sid') === sid && !root.hidden) decorateDetail(root, lastDet.d); });
      if (!hit) return;
    }
    const n = hit.data; const role = roleOf(d, n);
    const col = $('.v26-hist-body .v26-hist-col', root); const win = col && $('.v26-hist-winner', col);
    if (!col || !win) return;
    const hasNote = !!(n && (n.note || n.photo_path));
    const by = (n && n.recorder_name) || (d.record && d.record.createdByName) || '';
    let anchor = win;
    if (hasNote || role === 'recorder') {
      const right = role === 'recorder'
        ? '<button type="button" class="v30-dbtn" data-v30-act="edit">' + ic(P.pencil, 'v30-ic-sm') + (hasNote ? 'Edit note' : 'Add note') + '</button>'
        : (by ? '<span class="v30-by">By ' + esc(by) + '</span>' : '');
      const thumb = n && (n.thumb_path || n.photo_path);
      const card = hasNote ? '<div class="v30-card">' + (n.photo_path ? '<button type="button" class="v30-dph" data-v30-act="photo" aria-label="Open photo full screen"><img alt="Photo from this game"></button>' : '') +
        (n.note ? '<p class="v30-text">' + esc(n.note) + '</p>' : '') + '</div>' : '';
      const sec = doc.createElement('section'); sec.className = 'v26-hist-sec v30-sec'; sec.setAttribute('data-v30', 'note'); sec.setAttribute('aria-label', 'Note');
      sec.innerHTML = '<div class="v26-hist-sec-h"><h3>Note</h3>' + right + '</div>' + card;
      win.after(sec); anchor = sec;
      if (thumb) { const im = $('.v30-dph img', sec); photoUrl(thumb).then((u) => { if (u && im.isConnected) { im.src = u; im.onerror = () => { URLS.delete(thumb); }; } }); }
    }
    if (role === 'recorder') {
      const g = d.game || {}; const f = FLAGS.get(sid) || {};
      const posted = typeof g.is_posted === 'boolean' ? g.is_posted : !!f.is_posted;
      const fail = !posted ? failedFor(sid, d.localId) : null;
      const sub = root.__v30Err ? 'Couldn\u2019t update. Try again.' : fail ? POST_FAILED : posted ? POSTED_SUB : PRIVATE_SUB;
      const vis = doc.createElement('section'); vis.className = 'v26-hist-sec v30-sec v30-vis'; vis.setAttribute('data-v30', 'vis'); vis.setAttribute('aria-label', 'Friends');
      vis.innerHTML = '<div class="v26-hist-sec-h"><h3>Friends</h3></div><div class="v30-vcard"><div class="v30-vtxt" id="v30-vt"><b>' + (posted ? 'Posted to friends' : 'Private') + '</b><span>' + esc(sub) + '</span></div>' +
        '<button type="button" class="v30-vbtn" data-v30-act="' + (posted ? 'unpost' : 'post') + '" aria-describedby="v30-vt"' + (root.__v30Busy ? ' disabled aria-busy="true"' : '') + '>' + (posted ? 'Unpost' : ic(P.people) + 'Post to friends') + '</button></div>';
      anchor.after(vis);
      if (fail) { fail.seen = true; pend.put(fail.localId, fail); syncStatus(); }
      const nf = failedFor(sid, d.localId, 'noteFail'); // the recorder has seen this game: drop the note-failure line
      if (nf && !nf.noteSeen) { nf.noteSeen = true; pend.put(nf.localId, nf); syncStatus(); }
    }
  }
  function redecorateDetail() { const D = DET(), st = D && D._state && D._state(); if (lastDet && st && st.mode === 'view' && st.data && lastDet.root.isConnected && !lastDet.root.hidden) decorateDetail(lastDet.root, st.data); }
  async function togglePosted(root, want) {
    const st = DET() && DET()._state && DET()._state(); const d = st && st.data; const sid = sidOf(d); if (!sid || root.__v30Busy) return;
    root.__v30Busy = true; root.__v30Err = false; decorateDetail(root, d);
    const r = await setPosted(sid, want);
    root.__v30Busy = false;
    if (r && r.ok) {
      const p = typeof r.is_posted === 'boolean' ? r.is_posted : want;
      if (d.game) { d.game.is_posted = p; d.game.posted_at = r.posted_at || null; }
      const f = FLAGS.get(sid) || {}; f.is_posted = p; FLAGS.set(sid, f);
      const fl = failedFor(sid, d.localId); if (fl) pend.put(fl.localId, null);
      syncStatus();
      // own posts live in the Feed: unpost drops the card from the Feed cache now; a re-post is picked up on the next refresh
      if (!p) { try { const Fd = global.TallyItV30Feed; if (Fd && typeof Fd.dropOwn === 'function') Fd.dropOwn(sid); } catch (_) {} }
    } else root.__v30Err = true;
    if (lastDet && lastDet.root === root) decorateDetail(root, d);
    const b = $('.v30-vbtn', root); if (b) { try { b.focus({ preventScroll: true }); } catch (_) {} }
  }
  function onDetailClick(e) {
    const root = doc.getElementById('v26-hist-sheet'); if (!root || !root.contains(e.target)) return;
    const b = e.target.closest('[data-v30-act]'); if (!b) return;
    const a = b.getAttribute('data-v30-act');
    if (a === 'post' || a === 'unpost') { e.preventDefault(); togglePosted(root, a === 'post'); }
    else if (a === 'edit') { e.preventDefault(); openEdit(b); }
    else if (a === 'photo') { e.preventDefault(); openViewer(b); }
  }

  // ---------------- Edit note sheet (the Log sheet's fields, Save note / Cancel) ----------------
  let EDIT = null, editPrev = null;
  function detailInfo() {
    const root = doc.getElementById('v26-hist-sheet'); const st = DET() && DET()._state && DET()._state(); const d = st && st.data;
    const name = root ? ($('.v26-hist-game', root) || {}).textContent || '' : '';
    const sub = root ? ($('.v26-hist-sub', root) || {}).textContent || '' : '';
    const date = (/([A-Z][a-z]{2} \d{1,2}, \d{4})/.exec(sub) || [])[1] || '';
    return { d, sid: sidOf(d), name, date, game: root ? root.getAttribute('data-game') || 'other' : 'other' };
  }
  function openEdit(from) {
    const info = detailInfo(); if (!info.sid) return;
    const n = (NOTES.get(info.sid) || {}).data || null;
    editPrev = from || doc.activeElement;
    let m = doc.getElementById('v30-edit');
    if (!m) {
      m = doc.createElement('div'); m.id = 'v30-edit'; m.className = 'v30-ls'; m.setAttribute('role', 'dialog'); m.setAttribute('aria-modal', 'true'); m.setAttribute('aria-labelledby', 'v30-edit-t');
      m.innerHTML = '<div class="v21-modal-sheet"><div class="v21-modal-handle" aria-hidden="true"></div><header class="v21-modal-head"><div><h3 id="v30-edit-t" class="v21-modal-title">Edit note</h3><p class="v21-modal-sub" id="v30-edit-sub"></p></div>' +
        '<button type="button" class="v21-modal-close" data-v30-x="1" aria-label="Close"><svg ' + S + '>' + P.close + '</svg></button></header>' + fieldsHtml('edit') +
        '<div class="v21-sheet-actions"><button type="button" class="v21-sheet-btn is-primary" id="btn-v30-edit-save"><svg ' + S + '>' + P.check + '</svg><span class="v21-sheet-btn-copy"><span class="v21-sheet-btn-title">Save note</span><span class="v21-sheet-btn-desc">Clear the text and remove the photo to delete the note.</span></span></button>' +
        '<button type="button" class="v21-sheet-cancel" data-v30-x="1">Cancel</button></div></div>';
      doc.body.appendChild(m);
      EDIT = Fields($('[data-v30-fields="edit"]', m));
      m.addEventListener('click', (e) => { if (e.target === m || e.target.closest('[data-v30-x]')) closeEdit(); else if (e.target.closest('#btn-v30-edit-save')) saveEdit(); });
      m.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeEdit(); } else if (e.key === 'Tab') trap(e, m); });
    }
    $('#v30-edit-sub', m).textContent = [info.name, info.date].filter(Boolean).join(' \u00b7 ');
    m.__sid = info.sid; m.__expected = n && n.updated_at || null;
    const keep = n && n.photo_path ? { photo_path: n.photo_path, thumb_path: n.thumb_path || null } : null;
    EDIT.reset({ note: n && n.note || '', keep, game: info.game });
    const save = doc.getElementById('btn-v30-edit-save'); save.disabled = false; save.removeAttribute('aria-busy'); $('.v21-sheet-btn-title', save).textContent = 'Save note';
    m.hidden = false;
    if (keep) photoUrl(keep.thumb_path || keep.photo_path).then((u) => { if (u && !m.hidden) { EDIT.reset({ note: EDIT.ta.value, keep, keepUrl: u, game: info.game }); } });
    try { EDIT.ta.focus({ preventScroll: true }); } catch (_) {}
  }
  function closeEdit() {
    const m = doc.getElementById('v30-edit'); if (!m || m.hidden) return;
    m.hidden = true; const p = editPrev; editPrev = null;
    if (p && p.isConnected) { try { p.focus({ preventScroll: true }); } catch (_) {} }
    else { const b = $('#v26-hist-sheet .v30-dbtn'); if (b) { try { b.focus({ preventScroll: true }); } catch (_) {} } }
  }
  async function saveEdit() {
    const m = doc.getElementById('v30-edit'); if (!m || !EDIT || EDIT.busy()) return;
    const save = doc.getElementById('btn-v30-edit-save'); if (save.disabled) return;
    save.disabled = true; save.setAttribute('aria-busy', 'true'); $('.v21-sheet-btn-title', save).textContent = 'Saving\u2026'; EDIT.msg('');
    const r = await saveNote(m.__sid, EDIT.note(), EDIT.photo(), m.__expected);
    save.disabled = false; save.removeAttribute('aria-busy'); $('.v21-sheet-btn-title', save).textContent = 'Save note';
    if (r && r.ok) { NOTES.set(m.__sid, { at: Date.now(), data: Object.assign({}, (NOTES.get(m.__sid) || {}).data || {}, r, { ok: true, can_edit: true }) }); closeEdit(); redecorateDetail(); try { const E = ENG(); if (E && E.refresh) E.refresh(); } catch (_) {} return; }
    EDIT.msg(tooLong(r) ? 'Couldn\u2019t save. Notes can be up to ' + NOTE_MAX + ' characters.' : r && r.error === 'conflict' ? 'This note was changed somewhere else. Close and open the game, then try again.' : r && r.retry ? 'Couldn\u2019t save. Check your connection and try again.' : ((r && r.message) || 'Couldn\u2019t save. Try again.'));
  }
  function trap(e, m) {
    const f = $$('button:not([disabled]),textarea,[href],input:not([type=file])', m).filter((x) => x.offsetParent !== null);
    if (!f.length) return; const a = f[0], z = f[f.length - 1];
    if (e.shiftKey && doc.activeElement === a) { e.preventDefault(); z.focus(); } else if (!e.shiftKey && doc.activeElement === z) { e.preventDefault(); a.focus(); }
  }

  // ---------------- full-screen photo ----------------
  let viewPrev = null;
  async function openViewer(from) {
    const info = detailInfo(); const n = (NOTES.get(info.sid) || {}).data; if (!n || !n.photo_path) return;
    viewPrev = from || doc.activeElement; closeViewer(true);
    const role = roleOf(info.d, n);
    const v = doc.createElement('div'); v.className = 'v30-viewer'; v.id = 'v30-viewer'; v.setAttribute('role', 'dialog'); v.setAttribute('aria-modal', 'true');
    v.setAttribute('aria-label', 'Photo from ' + info.name + (info.date ? ', ' + info.date : ''));
    v.innerHTML = '<div class="v30-viewer-top"><b>' + esc(info.name) + '</b>' + (info.date ? ' \u00b7 ' + esc(info.date) : '') + (role !== 'recorder' && n.recorder_name ? ' \u00b7 Photo by ' + esc(n.recorder_name) : '') + '</div>' +
      '<div class="v30-viewer-img"><p class="v30-viewer-msg" role="status">Loading photo\u2026</p></div>' +
      '<div class="v30-viewer-bar"><button type="button" class="v30-btn" data-v30-x="1" aria-label="Close photo"><svg class="v30-ic" ' + S + '>' + P.close + '</svg>Close</button></div>';
    doc.body.appendChild(v);
    v.addEventListener('click', (e) => { if (e.target.closest('[data-v30-x]')) closeViewer(); });
    v.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeViewer(); } else if (e.key === 'Tab') { e.preventDefault(); $('[data-v30-x]', v).focus(); } });
    try { $('[data-v30-x]', v).focus({ preventScroll: true }); } catch (_) {}
    const u = await photoUrl(n.photo_path); const box = $('.v30-viewer-img', v); if (!v.isConnected) return;
    if (u) { box.innerHTML = '<img alt="Photo from this game">'; $('img', box).src = u; }
    else $('.v30-viewer-msg', box).textContent = 'This photo can\u2019t be loaded right now.';
  }
  function closeViewer(silent) {
    const v = doc.getElementById('v30-viewer'); if (!v) return; v.remove();
    const p = viewPrev; viewPrev = null; if (!silent && p && p.isConnected) { try { p.focus({ preventScroll: true }); } catch (_) {} }
  }

  // ---------------- Friends: F1 ----------------
  function friendIdOf(row) {
    const b = $$('button[onclick]', row).map((x) => x.getAttribute('onclick') || '').find((s) => /includeFriendInNextGame/.test(s)) || '';
    const m = /includeFriendInNextGame\('([^']+)'\)/.exec(b); return m ? m[1] : '';
  }
  function decorateFriends() {
    const list = doc.getElementById('soc-friends-list'); if (!list) return;
    $$(':scope > .soc-row', list).forEach((r) => {
      const m = $('.soc-row-main', r); if (!m) return;
      const btn = $('.v30-fopen', m);
      if (!on()) { if (btn) { while (btn.firstChild) { if (btn.firstChild.classList && btn.firstChild.classList.contains('v30-chev')) btn.firstChild.remove(); else m.insertBefore(btn.firstChild, btn); } btn.remove(); } return; }
      if (btn) return;
      const id = friendIdOf(r); if (!id) return;
      const name = (($('.soc-row-name', m) || {}).textContent || 'Friend').trim();
      const b = doc.createElement('button'); b.type = 'button'; b.className = 'v30-fopen'; b.setAttribute('data-v30-friend', id); b.setAttribute('aria-label', 'Open ' + name + ': posted games');
      while (m.firstChild) b.appendChild(m.firstChild);
      b.insertAdjacentHTML('beforeend', '<svg class="v30-chev" ' + S + '>' + P.chev + '</svg>'); m.appendChild(b);
    });
  }
  let FS = null; // { el, id, name, code, games[], cursor, total, busy, prev }
  function openFriendSheet(btn) {
    const id = btn.getAttribute('data-v30-friend'); if (!id) return;
    const name = (($('.soc-row-name', btn) || {}).textContent || 'Friend').trim();
    const code = (($('.soc-row-sub', btn) || {}).textContent || '').replace(/^Code:\s*/, '').trim();
    closeFriendSheet(true);
    const el = doc.createElement('div'); el.className = 'v30-fs'; el.id = 'v30-fs'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true'); el.setAttribute('aria-labelledby', 'v30-fs-t');
    el.innerHTML = '<div class="v30-fs-col"><div class="v30-fs-head"><button type="button" class="v30-fs-back" data-v30-x="1" aria-label="Back to Friends"><svg class="v30-ic" ' + S + '>' + P.back + '</svg></button>' +
      '<div><h2 class="v30-fs-title" id="v30-fs-t" tabindex="-1">' + esc(name) + '</h2><p class="v30-fs-sub">Friend' + (code ? ' \u00b7 Code ' + esc(code) : '') + '</p></div></div>' +
      '<div class="v30-fs-h"><span>Posted games</span><span class="v30-fs-count"></span></div><div class="v30-fs-body"><p class="v30-fs-quiet" role="status">Loading games\u2026</p></div></div>';
    doc.body.appendChild(el);
    FS = { el, id, name, code, games: [], cursor: null, total: 0, busy: false, prev: btn, err: false };
    el.addEventListener('click', onFsClick);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { const D = DET(), st = D && D._state && D._state(); if (st) return; e.preventDefault(); closeFriendSheet(); }
      else if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('v27-hl-card')) { e.preventDefault(); openFsCard(e.target); }
    });
    try { $('#v30-fs-t', el).focus({ preventScroll: true }); } catch (_) {}
    loadFriendPage();
  }
  async function loadFriendPage() {
    const s = FS; if (!s || s.busy) return; s.busy = true; s.err = false; renderFs();
    const args = { p_friend_id: s.id, p_before_ended_at: s.cursor ? s.cursor.ended_at : null, p_before_id: s.cursor ? s.cursor.id : null, p_limit: 10 };
    const r = await rpc('list_friend_games', args);
    if (FS !== s) return;
    s.busy = false;
    if (r && r.ok) { s.games = s.games.concat(r.games || []); s.cursor = r.next_cursor || null; s.total = Number(r.total) || s.games.length; (r.games || []).forEach((x) => { FLAGS.set(String(x.game_id), { is_posted: !!x.is_posted, has_note: !!x.has_note, has_photo: !!x.has_photo }); }); }
    else s.err = true;
    renderFs();
  }
  function renderFs() {
    const s = FS; if (!s) return; const body = $('.v30-fs-body', s.el), cnt = $('.v30-fs-count', s.el);
    const L = LIST();
    cnt.textContent = s.games.length && s.total ? s.games.length + ' of ' + s.total : '';
    if (!s.games.length) {
      if (s.busy) { body.innerHTML = '<p class="v30-fs-quiet" role="status">Loading games\u2026</p>'; return; }
      if (s.err) { body.innerHTML = '<div class="v30-fs-empty" role="status"><b>Couldn\u2019t load ' + esc(s.name) + '\u2019s games.</b><span>Check your connection and try again.</span><button type="button" class="v30-fs-more" data-v30-more="1">Try again</button></div>'; return; }
      body.innerHTML = '<div class="v30-fs-empty" role="status"><b>' + esc(s.name) + ' hasn\u2019t posted a game yet.</b><span>Games show here when ' + esc(s.name) + ' picks Log and post.</span></div>'; return;
    }
    const keep = doc.activeElement && body.contains(doc.activeElement) ? doc.activeElement.getAttribute('data-game-id') || (doc.activeElement.hasAttribute('data-v30-more') ? 'more' : '') : '';
    let cards = '';
    F1_RENDER = true;
    try { cards = s.games.map((x) => { const rec = recordFromSummary(x); if (String(x.recorder_id || '') === String(s.id)) rec.createdBy = null; /* no "Shared by <this friend>" on their own sheet */ return L && L._cardHtml ? L._cardHtml(rec, Date.now()) : ''; }).join(''); } finally { F1_RENDER = false; }
    body.innerHTML = '<div class="v30-fs-list">' + cards + '</div>' +
      (s.cursor ? '<button type="button" class="v30-fs-more" data-v30-more="1"' + (s.busy ? ' disabled aria-busy="true"' : '') + '>' + (s.busy ? 'Loading\u2026' : s.err ? 'Couldn\u2019t load more. Try again' : 'Show more games') + '</button>'
        : '<p class="v30-fs-end">' + (s.total > 10 ? 'That\u2019s all ' + s.total + ' posted games.' : 'That\u2019s every posted game.') + '</p>');
    $$('.v27-hl-card', body).forEach((c, i) => {
      const x = s.games[i]; if (!x) return;
      if (!x.i_played) { c.insertAdjacentHTML('beforeend', '<div class="v30-you">You were not in this game</div>'); c.setAttribute('aria-label', c.getAttribute('aria-label').replace(/\. Open details$/, '. You were not in this game. Open details')); }
    });
    if (keep) { const t = keep === 'more' ? $('[data-v30-more]', body) : $('.v27-hl-card[data-game-id="' + keep + '"]', body); if (t) { try { t.focus({ preventScroll: true }); } catch (_) {} } }
  }
  function openFsCard(card) { const id = card.getAttribute('data-game-id'); const D = DET(); if (id && D && D.open) D.open(id, { returnFocus: card }); }
  function onFsClick(e) {
    if (e.target.closest('[data-v30-x]')) { closeFriendSheet(); return; }
    if (e.target.closest('[data-v30-more]')) { loadFriendPage(); return; }
    const c = e.target.closest('.v27-hl-card'); if (c) openFsCard(c);
  }
  function closeFriendSheet(silent) {
    const s = FS; if (!s) return; FS = null; s.el.remove();
    if (!silent && s.prev && s.prev.isConnected) { try { s.prev.focus({ preventScroll: true }); } catch (_) {} }
  }
  function onDocClick(e) {
    const f = e.target.closest && e.target.closest('.v30-fopen'); if (f && on()) { e.preventDefault(); openFriendSheet(f); return; }
    onDetailClick(e);
  }

  // ---------------- wiring ----------------
  function init() {
    wrapSave();
    doc.addEventListener('click', onDocClick);
    // the Log sheet opens by un-hiding #v21-end-game-modal (v21 controller); reset the fields each time
    const m = doc.getElementById('v21-end-game-modal');
    if (m && global.MutationObserver) {
      let was = !m.hidden;
      new MutationObserver(() => { const now = !m.hidden; if (now && !was) onLogOpen(); was = now; }).observe(m, { attributes: true, attributeFilter: ['hidden', 'class'] });
    }
    const fl = doc.getElementById('soc-friends-list');
    if (fl && global.MutationObserver) new MutationObserver(() => { check(); decorateFriends(); }).observe(fl, { childList: true });
    const hl = doc.getElementById('history-list');
    if (hl && global.MutationObserver) new MutationObserver(() => { check(); syncStatus(); retryPending(false); }).observe(hl, { childList: true });
    global.addEventListener('online', () => { probe(true).then(() => retryPending(true)); });
    // a different account (or sign out) re-checks v30 at the next entry point
    setTimeout(check, 1500);
  }
  global.TallyItV30 = {
    isOn: on, probe, check, beforeLog, logAndPost, onLogOpen, cardMarks, decorateDetail, decorateFriends, retryPending,
    openFriendSheet: (id, name) => { const b = doc.createElement('button'); b.setAttribute('data-v30-friend', id); b.innerHTML = '<span class="soc-row-name">' + esc(name || 'Friend') + '</span>'; openFriendSheet(b); },
    closeFriendSheet, closeEdit, closeViewer,
    // shared with v30_feed.js (the Friends Feed): gate changes, rpc, signed-URL cache, card html without marks
    onChange: (f) => { if (typeof f === 'function') LISTENERS.push(f); }, _rpc: rpc, _user: user, _client: client,
    _cardNoMarks: (fn) => { NO_MARKS = true; try { return fn(); } finally { NO_MARKS = false; } },
    _afterSave: afterSave, _saveNote: saveNote, _running: RUNNING, _pending: pend, _flags: FLAGS, _notes: NOTES, _urls: URLS, _processImage: processImage, pure: PURE
  };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true }); else init();
})(typeof window !== 'undefined' ? window : globalThis);
