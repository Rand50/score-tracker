// v30 game notes + posting: appended after mock-social.js (served as the supabase CDN script by v30_notes.js).
// sessionStorage.__v30 = 'on' answers like backend/v30-game-notes @ 0661cf2 (get_game_note, update_game_note, list_friend_games,
// set_game_posted, get_game_detail with is_posted / read_only, storage bucket game-photos, games.is_posted / has_note / has_photo).
// Off (default): those RPCs fall through to mock-social.js, which answers PGRST202 like a project without the v30 SQL.
// Failure switches: __v30_post_fail (set_game_posted network error), __v30_rpc_down (every v30 RPC network error).
(function () {
  const on = () => sessionStorage.getItem('__v30') === 'on';
  const FNS = ['get_game_note', 'update_game_note', 'list_friend_games', 'set_game_posted', 'get_game_detail'];
  const ld = () => { const d = JSON.parse(sessionStorage.getItem('__v30db') || '{}'); d.notes = d.notes || {}; d.objects = d.objects || {}; d.signs = d.signs || 0; return d; };
  const sv = (d) => sessionStorage.setItem('__v30db', JSON.stringify(d));
  window.__v30db = ld;
  window.__v30calls = [];
  const sdb = () => JSON.parse(sessionStorage.getItem('__sdb') || '{}');
  const saveSdb = (d) => sessionStorage.setItem('__sdb', JSON.stringify(d));
  const me = () => { try { const s = JSON.parse(sessionStorage.getItem('__mock_session')); return s && s.user ? s.user.id : null; } catch (_) { return null; } };
  const now = () => new Date().toISOString();
  const orig = window.supabase.createClient;
  window.supabase.createClient = function () {
    const c = orig.apply(this, arguments);
    const rpc0 = c.rpc, from0 = c.from;
    function ctx() {
      const d = sdb(); ['profiles', 'friendships', 'games', 'game_participants'].forEach((t) => { d[t] = d[t] || []; });
      const u = me(); const parts = (gid) => d.game_participants.filter((p) => p.game_id === gid);
      const players = (g) => [g.created_by].concat(parts(g.id).map((p) => p.user_id)).filter(Boolean);
      const friends = (a, b) => d.friendships.some((f) => f.status === 'accepted' && ((f.requester_id === a && f.addressee_id === b) || (f.requester_id === b && f.addressee_id === a)));
      const isPlayer = (g) => g.created_by === u || parts(g.id).some((p) => p.user_id === u);
      const canView = (g) => isPlayer(g) || (g.is_posted && players(g).some((pid) => friends(pid, u)));
      const name = (id) => { const p = d.profiles.find((x) => x.id === id); return p ? p.display_name : null; };
      return { d, u, parts, players, friends, isPlayer, canView, name };
    }
    function summary(x, g, n) {
      const ps = x.parts(g.id).slice().sort((a, b) => (a.seat_order || 0) - (b.seat_order || 0));
      const ok = x.canView(g);
      return { game_id: g.id, game_type: g.game_type, version: g.version || null, ended_at: g.ended_at, is_posted: !!g.is_posted, posted_at: g.posted_at || null,
        players: ps.map((p) => ({ display_name: p.display_name, score: p.score, place: null, is_winner: !!p.is_winner, is_me: p.user_id === x.u, deleted: false })),
        winner_name: g.winner || null, i_played: x.isPlayer(g), recorder_id: g.created_by, recorder_name: x.name(g.created_by),
        has_note: ok && !!(n && n.note), has_photo: ok && !!(n && n.photo_path), note: ok && n ? n.note : null, photo_path: ok && n ? n.photo_path : null,
        thumb_path: ok && n ? n.thumb_path : null, can_edit: g.created_by === x.u, note_updated_at: ok && n ? n.updated_at : null };
    }
    function syncFlags(gid, n) { const d = sdb(); const g = (d.games || []).find((r) => r.id === gid); if (g) { g.has_note = !!(n && n.note); g.has_photo = !!(n && n.photo_path); saveSdb(d); } }
    c.rpc = async function (fn, args) {
      if (on() && fn === 'get_my_favorites') return { data: { ok: true, favorites: [] }, error: null }; // v26 live alongside v30
      if (!on() || !FNS.includes(fn)) return rpc0(fn, args);
      window.__v30calls.push([fn, JSON.parse(JSON.stringify(args || {}))]);
      if (sessionStorage.getItem('__v30_rpc_down') && fn !== 'get_game_detail') return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
      if (fn === 'set_game_posted' && sessionStorage.getItem('__v30_post_fail')) return { data: null, error: { code: '', message: 'TypeError: Failed to fetch' } };
      const x = ctx(); const v = ld();
      if (!x.u) return { data: { ok: false, error: 'not_signed_in', message: 'Sign in first.' }, error: null };
      const g = args && args.p_game_id ? x.d.games.find((r) => r.id === args.p_game_id) : null;
      if (fn === 'get_game_note') {
        if (!g || !x.canView(g)) return { data: { ok: false, error: 'not_found', message: 'Game not found.' }, error: null };
        const n = v.notes[g.id] || {};
        return { data: { ok: true, game_id: g.id, note: n.note || null, photo_path: n.photo_path || null, thumb_path: n.thumb_path || null, updated_at: n.updated_at || null,
          recorder_id: g.created_by, recorder_name: x.name(g.created_by), can_edit: g.created_by === x.u, game: summary(x, g, n) }, error: null };
      }
      if (fn === 'update_game_note') {
        if (!g) return { data: { ok: false, error: 'not_found', message: 'Game not found.' }, error: null };
        if (g.created_by !== x.u) return { data: { ok: false, error: 'forbidden', message: 'Only the player who recorded this game can edit its note.' }, error: null };
        const n0 = v.notes[g.id] || null;
        if (args.p_expected_updated_at && (!n0 || n0.updated_at !== args.p_expected_updated_at)) return { data: { ok: false, error: 'conflict', message: 'This note was changed somewhere else. Reload it and try again.' }, error: null };
        const note = String(args.p_note || '').trim() || null, path = args.p_photo_path || null, thumb = args.p_thumb_path || null;
        if (path && !v.objects[path]) return { data: { ok: false, error: 'photo_not_uploaded', message: 'Upload the photo first.' }, error: null };
        if (thumb && !/\.webp$/.test(thumb)) return { data: { ok: false, error: 'invalid_input', reason: 'thumb_path' }, error: null };
        if (!note && !path) { delete v.notes[g.id]; sv(v); syncFlags(g.id, null); return { data: { ok: true, game_id: g.id, note: null, photo_path: null, thumb_path: null, updated_at: null, can_edit: true }, error: null }; }
        const n = { note, photo_path: path, thumb_path: thumb, updated_at: now() }; v.notes[g.id] = n; sv(v); syncFlags(g.id, n);
        return { data: Object.assign({ ok: true, game_id: g.id, can_edit: true }, n), error: null };
      }
      if (fn === 'set_game_posted') {
        if (!g) return { data: { ok: false, error: 'not_found', message: 'Game not found.' }, error: null };
        if (g.created_by !== x.u) return { data: { ok: false, error: 'forbidden', message: 'Only the player who recorded this game can post it.' }, error: null };
        g.is_posted = !!args.p_posted; g.posted_at = g.is_posted ? now() : null; saveSdb(x.d);
        return { data: { ok: true, game_id: g.id, is_posted: g.is_posted, posted_at: g.posted_at }, error: null };
      }
      if (fn === 'list_friend_games') {
        const fid = args.p_friend_id;
        if (fid !== x.u && !x.friends(fid, x.u)) return { data: { ok: false, error: 'not_friends', message: 'You can only see games of your friends.' }, error: null };
        const all = x.d.games.filter((r) => r.is_posted && x.players(r).includes(fid) && x.canView(r))
          .sort((a, b) => (a.ended_at < b.ended_at ? 1 : a.ended_at > b.ended_at ? -1 : (a.id < b.id ? 1 : -1)));
        let rest = all; if (args.p_before_ended_at) rest = all.filter((r) => r.ended_at < args.p_before_ended_at || (r.ended_at === args.p_before_ended_at && r.id < args.p_before_id));
        const lim = Math.min(Math.max(args.p_limit || 10, 1), 50); const page = rest.slice(0, lim); const more = rest.length > lim;
        return { data: { ok: true, total: all.length, games: page.map((r) => summary(x, r, v.notes[r.id])), next_cursor: more ? { ended_at: page[page.length - 1].ended_at, id: page[page.length - 1].id } : null }, error: null };
      }
      if (fn === 'get_game_detail') {
        if (!g) return { data: { ok: false, error: 'not_found', message: 'Game not found.' }, error: null };
        const ps = x.parts(g.id).slice().sort((a, b) => (a.seat_order || 0) - (b.seat_order || 0));
        const base = { id: g.id, game_key: g.game_type, game_type: g.game_type, played_at: g.ended_at, created_at: g.created_at, created_by: g.created_by, created_by_name: x.name(g.created_by),
          winner: g.winner, payload: g.payload || {}, players: ps.map((p) => ({ name: p.display_name, display_name: p.display_name, score: p.score, is_winner: !!p.is_winner, user_id: p.user_id || null })),
          is_posted: !!g.is_posted, posted_at: g.posted_at || null };
        if (x.isPlayer(g)) return { data: { ok: true, game: Object.assign(base, { can_edit: g.created_by === x.u, is_owner: g.created_by === x.u, read_only: g.created_by !== x.u, viewer: g.created_by === x.u ? 'recorder' : 'player' }) }, error: null };
        if (g.is_posted && x.canView(g)) {
          base.created_by = null; base.players.forEach((p) => { delete p.user_id; });
          if (base.payload && Array.isArray(base.payload.players)) base.payload = Object.assign({}, base.payload, { players: base.payload.players.map((p) => { const q = Object.assign({}, p); delete q.user_id; delete q.userId; return q; }) });
          return { data: { ok: true, game: Object.assign(base, { can_edit: false, is_owner: false, read_only: true, viewer: 'friend' }) }, error: null };
        }
        return { data: { ok: false, error: 'forbidden', message: 'You are not part of this game.' }, error: null };
      }
      return rpc0(fn, args);
    };
    // games select: has_note / has_photo / is_posted are plain row fields here (computed fields on the server)
    c.from = function (t) { return from0.call(c, t); };
    c.storage = { from: (bucket) => ({
      upload: async (path, blob, o) => {
        if (!on() || bucket !== 'game-photos') return { data: null, error: { message: 'Bucket not found' } };
        const v = ld(); const buf = new Uint8Array(await blob.arrayBuffer());
        const head = Array.from(buf.slice(0, 16)).map((b) => b.toString(16).padStart(2, '0')).join('');
        const s = String.fromCharCode.apply(null, Array.from(buf.slice(0, Math.min(buf.length, 4096))));
        v.objects[path] = { type: (o && o.contentType) || blob.type, size: blob.size, head, exifMarker: /Exif|GPS-Leak-Model|TestCam/.test(s) };
        sv(v); window.__v30calls.push(['upload', { path, type: v.objects[path].type, size: blob.size }]); return { data: { path }, error: null };
      },
      createSignedUrl: async (path, ttl) => { const v = ld(); v.signs++; sv(v); window.__v30calls.push(['sign', { path, ttl }]); return { data: { signedUrl: '/__v30photo/' + encodeURIComponent(path) + '?ttl=' + ttl + '&n=' + v.signs }, error: null }; }
    }) };
    return c;
  };
})();
