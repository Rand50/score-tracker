/* ==========================================================================
   TallyIt v26 - Past game detail + editing (window.TallyItRecordTools + module.exports)

   describeRecord(record, opts)          -> display model (players, placements, rounds, totals)
   recomputeRecord(record, edits, opts)  -> { ok, record, errors, warnings, changes }
   canEditRecord(record, user)           -> { canEdit, readOnly, reason }
   canEditSeat(game, seat)               -> { canEdit, readOnly, reason }
   isDeletedSeat(seat)                   -> true only when deleted_at / deletedAt is set
   stampDeletedAt(record, detailGame)    -> copies deleted_at from get_game_detail onto seats
   applyServerLock(record, serverResult) -> restores the stored record on seat_deleted
   buildSharedEdit(before, after)        -> { game_id, game, participants } for the Supabase save path

   Works with local history records (players + rounds[{prev,deltas,...}]) and
   normalized shared rows (social_auth normalizeGameRow output). Records with
   no usable round data fall back to final scores only.
   Covers all 11 games: flip7, 7wonders, carcassonne, catan, ohhell, hearts,
   nertz, rummikub, qwirkle, spoons, other.
   ========================================================================== */
(function (global) {
  'use strict';

  const GAMES = {
    flip7:       { name: 'Flip 7',      low: false, unit: 'Round' },
    '7wonders':  { name: '7 Wonders',   low: false, unit: null },
    carcassonne: { name: 'Carcassonne', low: false, unit: 'Score' },
    catan:       { name: 'Catan',       low: false, unit: 'Turn' },
    ohhell:      { name: 'Oh Hell',     low: false, unit: 'Round' },
    hearts:      { name: 'Hearts',      low: true,  unit: 'Hand' },
    nertz:       { name: 'Nertz',       low: false, unit: 'Round' },
    rummikub:    { name: 'Rummikub',    low: true,  unit: 'Round' },
    qwirkle:     { name: 'Qwirkle',     low: false, unit: 'Turn' },
    spoons:      { name: 'Spoons',      low: false, unit: 'Round' },
    other:       { name: 'Custom',      low: false, unit: 'Round' }
  };
  const ALIASES = { seven_wonders: '7wonders', 'seven-wonders': '7wonders', '7_wonders': '7wonders', flip_7: 'flip7', 'flip-7': 'flip7',
    oh_hell: 'ohhell', 'oh-hell': 'ohhell', custom: 'other', settlers: 'catan' };
  const CATAN_CATS = [
    { key: 'settlements', label: 'Settlements', vp: 1 }, { key: 'cities', label: 'Cities', vp: 2 },
    { key: 'longestRoad', label: 'Longest Road', vp: 2 }, { key: 'largestArmy', label: 'Largest Army', vp: 2 },
    { key: 'vpCards', label: 'VP Cards', vp: 1 }
  ];
  const SW_CATS = ['military', 'treasury', 'wonder', 'civilian', 'commercial', 'guilds', 'science', 'leaders', 'cities', 'armada'];

  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
  function gameKeyOf(rec) {
    const k = String((rec && (rec.game_key || rec.type || rec.game_type || (rec.meta && rec.meta.game_key))) || 'other').trim().toLowerCase();
    const g = ALIASES[k] || k;
    return GAMES[g] ? g : 'other';
  }
  function lib(name, path) {
    if (global[name]) return global[name];
    try { if (typeof require === 'function') return require(path); } catch (e) {}
    return null;
  }
  const Hearts = () => lib('TallyItHearts', './hearts_scoring.js');
  const OhHell = () => lib('TallyItOhHell', './ohhell_scoring.js');
  const SW = () => lib('SevenWondersLogic', './seven_wonders_logic.js');

  function isLow(rec, gk) {
    if (typeof rec.lowWins === 'boolean') return rec.lowWins;
    if (typeof rec.low === 'boolean') return rec.low;
    if (rec.meta && typeof rec.meta.low === 'boolean') return rec.meta.low;
    if (gk === 'rummikub') return rec.rkScoringMode === 'points_up';
    return GAMES[gk].low;
  }
  function playerName(rec, p) {
    if (!p) return '';
    if (gameKeyOf(rec) === 'nertz' && Array.isArray(p.members) && p.members.length && !p.name) return p.members.map((m) => m.name).join(' & ');
    return String(p.name || p.display_name || '').trim();
  }
  function playerUserId(p) { return (p && (p.userId || p.user_id)) || null; }

  // Deleted-account seats are locked only by a timestamp. Display name is not a
  // signal: a guest can be typed as "Deleted player", and a null user id is every guest.
  // deleted_at (or deletedAt) must be non-null and non-empty. Check this predicate
  // for participants, players, members, and roster entries.
  function isDeletedSeat(seat) {
    if (!seat || typeof seat !== 'object') return false;
    const stamps = [seat.deleted_at, seat.deletedAt];
    return stamps.some((at) => at != null && !(typeof at === 'string' && at.trim() === ''));
  }
  function hasOwn(obj, key) { return !!obj && Object.prototype.hasOwnProperty.call(obj, key); }
  function participantRows(rec) {
    if (!rec || typeof rec !== 'object') return null;
    if (Array.isArray(rec.participants)) return rec.participants;
    if (Array.isArray(rec.game_participants)) return rec.game_participants;
    return null;
  }
  function rosterLists(rec) {
    const out = [];
    if (!rec || typeof rec !== 'object') return out;
    ['roster', 'rosters', 'nzRoster'].forEach((key) => {
      if (Array.isArray(rec[key])) out.push({ key, meta: false, list: rec[key] });
      if (rec.meta && Array.isArray(rec.meta[key])) out.push({ key, meta: true, list: rec.meta[key] });
    });
    return out;
  }
  function sameSeat(a, b) {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (a === b) return true;
    const ida = a.user_id ?? a.userId ?? null;
    const idb = b.user_id ?? b.userId ?? null;
    if (ida != null && ida !== '' && idb != null && idb !== '' && String(ida) === String(idb)) return true;
    const na = a.display_name ?? a.displayName ?? a.name ?? '';
    const nb = b.display_name ?? b.displayName ?? b.name ?? '';
    return na !== '' && na === nb;
  }
  function winFlag(part, seat, player) {
    if (part && typeof part.is_winner === 'boolean') return part.is_winner;
    if (seat && typeof seat.is_winner === 'boolean') return seat.is_winner;
    if (seat && typeof seat.isWinner === 'boolean') return seat.isWinner;
    if (player && player !== seat && typeof player.is_winner === 'boolean') return player.is_winner;
    if (player && player !== seat && typeof player.isWinner === 'boolean') return player.isWinner;
    return false;
  }
  // One snapshot per expanded seat (team members are their own seats) that has deleted_at.
  function lockedSnapshots(rec) {
    if (!rec || typeof rec !== 'object') return [];
    const parts = participantRows(rec) || [];
    const rows = [];
    let n = 0;
    const players = Array.isArray(rec.players) ? rec.players : [];
    const push = (player, member, part, pi, mi) => {
      const seat = member || player;
      if (!isDeletedSeat(seat) && !isDeletedSeat(player) && !isDeletedSeat(part)) return;
      const scoreFrom = (part && part.score != null && part.score !== '' && Number.isFinite(Number(part.score))) ? part
        : ((player && player.score != null && player.score !== '' && Number.isFinite(Number(player.score))) ? player : seat);
      const order = (part && part.seat_order != null && part.seat_order !== '' && Number.isFinite(Number(part.seat_order)))
        ? Number(part.seat_order)
        : ((seat && seat.seat_order != null && seat.seat_order !== '' && Number.isFinite(Number(seat.seat_order))) ? Number(seat.seat_order) : n);
      const uidSrc = (part && (hasOwn(part, 'user_id') || hasOwn(part, 'userId'))) ? part : seat;
      const stampSrc = [part, seat, player].find((s) => s && (s.deleted_at != null || s.deletedAt != null));
      const stamp = stampSrc ? (stampSrc.deleted_at != null ? stampSrc.deleted_at : stampSrc.deletedAt) : null;
      rows.push({
        pi, mi, seat, player, member, part,
        id: (part && part.id != null) ? part.id : (seat && seat.id != null ? seat.id : null),
        seat_order: order,
        user_id: uidSrc.user_id ?? uidSrc.userId ?? null,
        display_name: (part && (part.display_name || part.displayName || part.name)) || (seat.display_name ?? seat.displayName ?? seat.name) || '',
        score: num(scoreFrom && scoreFrom.score),
        is_winner: winFlag(isDeletedSeat(part) ? part : null, seat, player),
        deleted_at: (stamp != null && !(typeof stamp === 'string' && stamp.trim() === '')) ? stamp : null
      });
    };
    if (players.length) {
      players.forEach((p, pi) => {
        if (Array.isArray(p.members) && p.members.length) p.members.forEach((m, mi) => { push(p, m, parts[n] || null, pi, mi); n += 1; });
        else { push(p, null, parts[n] || null, pi, null); n += 1; }
      });
    } else {
      parts.forEach((part, i) => { push(part, null, part, i, null); });
    }
    return rows;
  }
  function nameKeyOf(seat) {
    if (!seat || typeof seat !== 'object') return '';
    const raw = seat.name_key != null ? seat.name_key : (seat.display_name ?? seat.displayName ?? seat.name ?? '');
    return String(raw).trim().replace(/\s+/g, ' ').toLowerCase();
  }
  function detailGameOf(record, opts) {
    opts = opts || {};
    const candidates = [opts.detail, opts.game, record && record._v26detail, record && record.game];
    for (let i = 0; i < candidates.length; i++) {
      const g = candidates[i];
      if (g && typeof g === 'object' && (Array.isArray(g.participants) || Array.isArray(g.players))) return g;
    }
    return null;
  }
  // Copy deleted_at from a get_game_detail game onto the edit record. games.payload
  // does not carry the column. Names and scores are left alone. Idempotent.
  function stampDeletedAt(record, detailGame) {
    if (!record || typeof record !== 'object' || !detailGame || typeof detailGame !== 'object') return record;
    const pools = [];
    (Array.isArray(detailGame.participants) ? detailGame.participants : []).forEach((p) => pools.push(p));
    (Array.isArray(detailGame.players) ? detailGame.players : []).forEach((p) => {
      pools.push(p);
      (p && p.members || []).forEach((m) => pools.push(m));
    });
    const findSrc = (seat, index) => {
      if (!seat || typeof seat !== 'object') return null;
      if (seat.id != null) {
        const byId = pools.find((s) => s && s.id != null && String(s.id) === String(seat.id));
        if (byId) return byId;
      }
      const key = nameKeyOf(seat);
      if (!key) return null;
      const named = pools.filter((s) => s && nameKeyOf(s) === key);
      const order = (seat.seat_order != null && seat.seat_order !== '' && Number.isFinite(Number(seat.seat_order)))
        ? Number(seat.seat_order) : (Number.isInteger(index) ? index : null);
      if (order != null) {
        const byOrder = named.filter((s) => s.seat_order != null && Number(s.seat_order) === order);
        if (byOrder.length) return byOrder[0];
      }
      return named.length === 1 ? named[0] : null;
    };
    const applyStamp = (seat, src) => {
      if (!seat || !src) return;
      const at = src.deleted_at != null ? src.deleted_at : src.deletedAt;
      if (at == null || (typeof at === 'string' && at.trim() === '')) return;
      if (seat.deleted_at == null || (typeof seat.deleted_at === 'string' && seat.deleted_at.trim() === '')) seat.deleted_at = at;
      if (seat.id == null && src.id != null) seat.id = src.id;
      if ((seat.seat_order == null || seat.seat_order === '') && src.seat_order != null) seat.seat_order = src.seat_order;
    };
    (record.players || []).forEach((p, i) => {
      applyStamp(p, findSrc(p, i));
      (p && p.members || []).forEach((m, mi) => applyStamp(m, findSrc(m, m && m.seat_order != null ? Number(m.seat_order) : mi)));
    });
    (participantRows(record) || []).forEach((p, i) => applyStamp(p, findSrc(p, p && p.seat_order != null ? Number(p.seat_order) : i)));
    rosterLists(record).forEach((r) => r.list.forEach((s, i) => applyStamp(s, findSrc(s, s && s.seat_order != null ? Number(s.seat_order) : i))));
    const existingParts = participantRows(record);
    if ((!existingParts || !existingParts.length) && Array.isArray(detailGame.participants)) {
      record.participants = detailGame.participants.map((p) => ({
        id: p.id != null ? p.id : null,
        seat_order: p.seat_order,
        user_id: p.user_id ?? p.userId ?? null,
        display_name: p.display_name ?? p.displayName ?? p.name,
        score: p.score,
        is_winner: typeof p.is_winner === 'boolean' ? p.is_winner : !!p.isWinner,
        deleted_at: (p.deleted_at != null && !(typeof p.deleted_at === 'string' && p.deleted_at.trim() === '')) ? p.deleted_at
          : ((p.deletedAt != null && !(typeof p.deletedAt === 'string' && p.deletedAt.trim() === '')) ? p.deletedAt : null),
        name_key: p.name_key
      }));
    }
    return record;
  }
  function stampFromOpts(record, opts) {
    const detail = detailGameOf(record, opts);
    if (detail) stampDeletedAt(record, detail);
    return record;
  }
  // Server said this edit hit a locked seat. Drop the refused edit and keep the stored record.
  function applyServerLock(record, serverResult) {
    const res = serverResult || {};
    const locked = res.ok === false && (res.error === 'seat_deleted' || res.code === 'seat_deleted');
    if (!locked) return { ok: true, locked: false, record: record, errors: [] };
    const restored = record && typeof record === 'object' ? clone(record) : record;
    const pid = res.participant_id != null ? res.participant_id : res.participantId;
    if (restored && pid != null) {
      const seats = [];
      (restored.players || []).forEach((p) => { seats.push(p); (p && p.members || []).forEach((m) => seats.push(m)); });
      (participantRows(restored) || []).forEach((p) => seats.push(p));
      const hit = seats.find((s) => s && s.id != null && String(s.id) === String(pid));
      if (hit && !isDeletedSeat(hit)) hit.deleted_at = res.deleted_at || new Date(0).toISOString();
    }
    return {
      ok: false, error: 'seat_deleted', locked: true, record: restored, participant_id: pid != null ? pid : null,
      errors: [res.message || 'This seat belongs to a deleted account and cannot be changed.']
    };
  }
  function isLocator(seat) {
    if (!seat || typeof seat !== 'object' || Array.isArray(seat) || !Number.isInteger(seat.index)) return false;
    return Object.keys(seat).every((k) => k === 'index' || k === 'memberIndex');
  }
  function resolveSeat(game, seat) {
    if (!game || typeof game !== 'object' || seat == null) return null;
    if (typeof seat === 'number') {
      if (game.players && game.players[seat]) return game.players[seat];
      const parts = participantRows(game);
      return (parts && parts[seat]) || null;
    }
    if (isLocator(seat)) {
      const p = game.players && game.players[seat.index];
      if (!p) return null;
      if (Number.isInteger(seat.memberIndex)) return (p.members && p.members[seat.memberIndex]) || null;
      return p;
    }
    if (typeof seat !== 'object') return null;
    let found = null;
    const scan = (s) => { if (!found && s === seat) found = s; };
    (game.players || []).forEach((p) => { scan(p); (p && p.members || []).forEach(scan); });
    (participantRows(game) || []).forEach(scan);
    rosterLists(game).forEach((r) => r.list.forEach(scan));
    if (found) return found;
    if (isDeletedSeat(seat) || seat.name != null || seat.display_name != null || seat.displayName != null || hasOwn(seat, 'user_id') || hasOwn(seat, 'userId')) return seat;
    return null;
  }
  function findSeatPath(game, target) {
    const players = (game && game.players) || [];
    for (let i = 0; i < players.length; i++) {
      if (players[i] === target) return { kind: 'player', index: i };
      const members = (players[i] && players[i].members) || [];
      for (let m = 0; m < members.length; m++) if (members[m] === target) return { kind: 'member', index: i, memberIndex: m };
    }
    const parts = participantRows(game) || [];
    for (let i = 0; i < parts.length; i++) if (parts[i] === target) return { kind: 'participant', index: i };
    const rosters = rosterLists(game);
    for (let r = 0; r < rosters.length; r++) {
      for (let i = 0; i < rosters[r].list.length; i++) {
        if (rosters[r].list[i] === target) return { kind: 'roster', key: rosters[r].key, meta: rosters[r].meta, index: i };
      }
    }
    return null;
  }
  function seatAtPath(game, path) {
    if (!path || !game) return null;
    if (path.kind === 'player') return game.players && game.players[path.index];
    if (path.kind === 'member') return game.players && game.players[path.index] && game.players[path.index].members && game.players[path.index].members[path.memberIndex];
    if (path.kind === 'participant') { const parts = participantRows(game); return parts && parts[path.index]; }
    if (path.kind === 'roster') { const bag = path.meta ? game.meta : game; return bag && bag[path.key] && bag[path.key][path.index]; }
    return null;
  }
  function canEditSeat(game, seat, opts) {
    if (!game || typeof game !== 'object') return { canEdit: false, readOnly: true, reason: 'unknown_seat' };
    stampFromOpts(game, opts);
    if (game.can_edit === false || game.canEdit === false) return { canEdit: false, readOnly: true, reason: 'read_only' };
    const s = resolveSeat(game, seat);
    if (!s) return { canEdit: false, readOnly: true, reason: 'unknown_seat' };
    if (isDeletedSeat(s) || (Array.isArray(s.members) && s.members.some(isDeletedSeat))) return { canEdit: false, readOnly: true, reason: 'seat_deleted' };
    return { canEdit: true, readOnly: false, reason: null };
  }
  function refuse(record, code, message) {
    return { ok: false, error: code, record, errors: [message], warnings: [], changes: [] };
  }
  // Reassign and relink (including a claim) attach a user_id. Both refuse a deleted_at seat.
  function assignSeat(record, seat, user, opts) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) return refuse(record, 'invalid_input', 'No game record.');
    stampFromOpts(record, opts);
    if (record.can_edit === false || record.canEdit === false) return refuse(record, 'read_only', 'This game is read-only');
    const target = resolveSeat(record, seat);
    if (!target) return refuse(record, 'unknown_seat', 'Unknown seat');
    if (isDeletedSeat(target)) return refuse(record, 'seat_deleted', 'A deleted player cannot be reassigned or relinked.');
    const uid = user && (user.user_id ?? user.userId ?? user.id);
    if (uid == null || String(uid).trim() === '') return refuse(record, 'invalid_input', 'A user_id is required.');
    const path = (typeof seat === 'number' || isLocator(seat)) ? null : findSeatPath(record, target);
    const rec = clone(record);
    const dest = path ? seatAtPath(rec, path) : resolveSeat(rec, seat);
    if (!dest || dest === seat) return refuse(record, 'unknown_seat', 'Unknown seat');
    if (isDeletedSeat(dest)) return refuse(record, 'seat_deleted', 'A deleted player cannot be reassigned or relinked.');
    dest.user_id = uid;
    dest.userId = uid;
    const nm = user.display_name ?? user.displayName ?? user.name;
    if (nm) {
      if ('name' in dest) dest.name = nm;
      else if (!('display_name' in dest) && !('displayName' in dest)) dest.name = nm;
      if ('display_name' in dest) dest.display_name = nm;
      if ('displayName' in dest) dest.displayName = nm;
    }
    return { ok: true, record: rec };
  }
  function reassignSeat(record, seat, user, opts) { return assignSeat(record, seat, user, opts); }
  function relinkSeat(record, seat, user, opts) { return assignSeat(record, seat, user, opts); }
  function lockedEditMessage(rec, e) {
    const p = rec.players[e.index];
    if (!p) return null;
    const member = Number.isInteger(e.memberIndex) ? (p.members && p.members[e.memberIndex]) : null;
    if (Number.isInteger(e.memberIndex) && !member) return null;
    const seatDeleted = member ? isDeletedSeat(member) : isDeletedSeat(p);
    const scoreLocked = seatDeleted || (!member && Array.isArray(p.members) && p.members.some(isDeletedSeat));
    const currentName = member
      ? String((member.display_name ?? member.displayName ?? member.name) || '').trim()
      : playerName(rec, p);
    const rename = e.name != null && String(e.name).trim() !== currentName;
    const assign = hasOwn(e, 'user_id') || hasOwn(e, 'userId') || e.reassign || e.relink || e.claim;
    const drop = e.delete === true || e.omit === true;
    const result = e.score != null || hasOwn(e, 'is_winner') || hasOwn(e, 'isWinner') || hasOwn(e, 'seat_order') || hasOwn(e, 'seatOrder');
    if ((drop || result) && scoreLocked) return drop
      ? 'A deleted player cannot be removed from the game.'
      : 'A deleted player\'s score, result, and seat cannot be edited.';
    if (rename && seatDeleted) return 'A deleted player cannot be renamed.';
    if (assign && (seatDeleted || scoreLocked)) return 'A deleted player cannot be reassigned or relinked.';
    return null;
  }
  // Keep deleted seats in player / member / roster lists. Living rows come from `after`.
  function mergeLockedList(beforeList, afterList) {
    const before = Array.isArray(beforeList) ? beforeList : [];
    const after = Array.isArray(afterList) ? afterList : [];
    const locked = before.some((s) => s && (isDeletedSeat(s) || (Array.isArray(s.members) && s.members.some(isDeletedSeat))));
    if (!locked) return after;
    const used = new Set();
    const take = (pred) => {
      const idx = after.findIndex((s, i) => !used.has(i) && pred(s, i));
      if (idx < 0) return null;
      used.add(idx);
      return after[idx];
    };
    const out = [];
    before.forEach((b, i) => {
      if (!b || typeof b !== 'object') return;
      const rowLocked = isDeletedSeat(b) || (Array.isArray(b.members) && b.members.some(isDeletedSeat));
      if (rowLocked) {
        take((s) => isDeletedSeat(s) || sameSeat(s, b));
        const copy = clone(b);
        if (Array.isArray(b.members)) copy.members = b.members.map((m) => clone(m));
        out.push(copy);
      } else if (after[i] && !used.has(i) && !isDeletedSeat(after[i])) {
        used.add(i);
        const copy = clone(after[i]);
        if (Array.isArray(b.members)) copy.members = mergeLockedList(b.members, copy.members);
        out.push(copy);
      } else {
        const a = take((s) => sameSeat(s, b));
        if (a) {
          const copy = clone(a);
          if (Array.isArray(b.members)) copy.members = mergeLockedList(b.members, copy.members);
          out.push(copy);
        }
      }
    });
    after.forEach((s, i) => { if (!used.has(i)) out.push(clone(s)); });
    return out;
  }
  function restoreRosters(dst, src) {
    if (!src || !dst) return;
    ['roster', 'rosters', 'nzRoster'].forEach((key) => {
      if (Array.isArray(src[key]) && src[key].some(isDeletedSeat)) dst[key] = mergeLockedList(src[key], dst[key]);
      if (src.meta && Array.isArray(src.meta[key]) && src.meta[key].some(isDeletedSeat)) {
        dst.meta = dst.meta || {};
        dst.meta[key] = mergeLockedList(src.meta[key], dst.meta[key]);
      }
    });
  }

  // ---------------- round data detection ----------------
  // Converts module-style qwirkle rounds ({playerIdx, score}) to engine deltas.
  function normalizeRounds(rec) {
    const n = (rec.players || []).length;
    const raw = Array.isArray(rec.rounds) ? rec.rounds : [];
    return raw.map((r) => {
      if (!r || typeof r !== 'object') return null;
      if (Array.isArray(r.deltas) && r.deltas.length === n) return r;
      if (typeof r.playerIdx === 'number' && r.score != null) {
        const deltas = Array.from({ length: n }, (_, i) => (i === r.playerIdx ? num(r.score) : 0));
        return { ...r, by: r.playerIdx, deltas };
      }
      return null;
    });
  }
  function usableRounds(rec, gk) {
    if (gk === 'spoons' || gk === '7wonders') return false;
    const rs = normalizeRounds(rec);
    return rs.length > 0 && rs.every(Boolean);
  }
  function spoonsEliminations(rec) {
    const m = rec.meta || {};
    const src = (m.spoons && m.spoons.eliminations) || m.eliminations;
    if (Array.isArray(src) && src.length) return src.map((e) => ({ player: e.player, round: num(e.round) }));
    const rs = Array.isArray(rec.rounds) ? rec.rounds : [];
    const fromRounds = rs.map((r, i) => r && (r.eliminated || (r.detail && r.detail.eliminated))
      ? { player: r.eliminated || r.detail.eliminated, round: num(r.round || (r.detail && r.detail.round) || i + 1) } : null).filter(Boolean);
    if (fromRounds.length) return fromRounds;
    return (rec.players || []).filter((p) => p.eliminatedRound != null).map((p) => ({ player: p.name, round: num(p.eliminatedRound) }))
      .sort((a, b) => a.round - b.round);
  }

  // ---------------- placements ----------------
  function rankBy(rows, cmp) {
    const order = rows.map((r, i) => ({ r, i })).sort((a, b) => cmp(a.r, b.r) || a.i - b.i);
    let place = 1;
    order.forEach((o, k) => { if (k > 0 && cmp(order[k - 1].r, o.r) !== 0) place = k + 1; o.r.place = place; });
    return rows;
  }
  function computePlacements(rec, gk, scores, extra) {
    const rows = scores.map((s, i) => ({ index: i, score: s }));
    if (gk === 'spoons') {
      const elim = extra.eliminations || [];
      const n = rows.length;
      const outPos = {}; elim.forEach((e, k) => { outPos[String(e.player).toLowerCase()] = k; });
      const names = (rec.players || []).map((p) => playerName(rec, p).toLowerCase());
      const remaining = names.filter((nm) => !(nm in outPos)).length;
      rows.forEach((r) => {
        const k = outPos[names[r.index]];
        r.place = k == null ? 1 : n - k;
        r.score = n - r.place;
        r.eliminatedRound = k == null ? null : elim[k].round;
      });
      rows.forEach((r) => { r.isWinner = remaining === 1 && r.place === 1; });
      return rows;
    }
    const low = isLow(rec, gk);
    const coins = extra.coins || [];
    rankBy(rows, (a, b) => {
      const d = low ? a.score - b.score : b.score - a.score;
      if (d) return d;
      if (gk === '7wonders') {
        const group = rows.filter((r) => r.score === a.score);
        if (group.some((r) => coins[r.index] == null)) return 0;
        return coins[b.index] - coins[a.index];
      }
      return 0;
    });
    rows.forEach((r) => { r.isWinner = rows.length > 0 && r.place === 1; });
    return rows;
  }

  // ---------------- score computation ----------------
  function catanScore(bd) { return CATAN_CATS.reduce((s, c) => s + num(bd && bd[c.key]) * c.vp, 0); }
  function hasCatanBreakdown(rec) {
    return (rec.players || []).some((p) => p.breakdown && CATAN_CATS.some((c) => num(p.breakdown[c.key])));
  }
  function swCoinOf(p) {
    const L = SW();
    if (L && typeof L.swCoinValue === 'function') return L.swCoinValue(p);
    const n = Number(p && (p.coins != null ? p.coins : p.tiebreakCoins));
    return Number.isFinite(n) ? n : null;
  }
  function swTieCoinsComplete(players, scores, coins) {
    const L = SW();
    if (!L || typeof L.swTopTieCoinsComplete !== 'function') return false;
    const shaped = (players || []).map((p, i) => {
      const o = { score: scores[i] };
      const c = coins ? coins[i] : null;
      if (c != null && c !== '') o.coins = c;
      return o;
    });
    return L.swTopTieCoinsComplete(shaped);
  }
  function storedSwFlag(p) {
    if (!p || typeof p !== 'object') return false;
    if (typeof p.is_winner === 'boolean') return p.is_winner;
    if (typeof p.isWinner === 'boolean') return p.isWinner;
    return false;
  }
  function storedWinnerText(rec) {
    if (rec && typeof rec.winner === 'string' && rec.winner.trim()) return rec.winner;
    if (rec && Array.isArray(rec.winnerNames) && rec.winnerNames.length) return rec.winnerNames.join(', ');
    if (rec && Array.isArray(rec.winner_names) && rec.winner_names.length) return rec.winner_names.join(', ');
    return '';
  }
  function swTotals(rec) {
    const L = SW();
    return (rec.players || []).map((p) => {
      if (L && p.scores) { const c = L.swComputePlayerTotal(p, rec.expansions || (rec.meta && rec.meta.expansions)); return { score: c.total, coins: c.coins, treasuryVp: c.treasuryVp, scienceVp: c.scienceVp }; }
      return { score: num(p.score), coins: swCoinOf(p) };
    });
  }

  // Replays rounds so prev/deltas are consistent; handles Flip 7 resets.
  function rebuildRounds(rounds, n) {
    const running = Array(n).fill(0);
    return rounds.map((r) => {
      const prev = running.slice();
      let deltas = r.deltas.map(num);
      if (r.mode === 'reset') deltas = prev.map((s) => -s);
      deltas.forEach((d, i) => { running[i] += d; });
      return { ...r, prev, deltas };
    });
  }
  function sumRounds(rounds, n) {
    const t = Array(n).fill(0);
    rebuildRounds(rounds, n).forEach((r) => r.deltas.forEach((d, i) => { t[i] += d; }));
    return t;
  }

  function roundLabel(gk, r, k, rec) {
    const names = (rec.players || []).map((p) => playerName(rec, p));
    if (gk === 'hearts') return 'Hand ' + (r.handNumber || k + 1) + (r.passLabel ? ' (' + r.passLabel + ')' : '');
    if (gk === 'ohhell') return 'Round ' + (r.roundNumber || k + 1) + (r.cardsDealt ? ' (' + r.cardsDealt + ' cards' + (r.trump ? ', ' + r.trump : '') + ')' : '');
    if (r.mode === 'reset') return 'Scores reset';
    if (r.mode === 'edit_adjustment') return 'Score correction';
    const by = typeof r.by === 'number' && names[r.by] ? ' (' + names[r.by] + ')' : '';
    return (GAMES[gk].unit || 'Round') + ' ' + (k + 1) + by;
  }
  function roundDetail(gk, r) {
    if (gk === 'hearts' && Array.isArray(r.entries)) return { entries: r.entries, shooterIdx: r.shooterIdx != null ? r.shooterIdx : -1 };
    if (gk === 'ohhell' && Array.isArray(r.entries)) return { entries: r.entries.map((e) => ({ bid: e.bid, tricksWon: e.tricksWon, exact: e.exact })) };
    if (r.detail && typeof r.detail === 'object') return clone(r.detail);
    return null;
  }

  // ======================= describeRecord =======================
  function describeRecord(record, opts) {
    opts = opts || {};
    const rec = record || {};
    const gk = gameKeyOf(rec);
    const players = Array.isArray(rec.players) ? rec.players : [];
    const n = players.length;
    const notes = [];
    let mode = 'final_only';
    let scores = players.map((p) => num(p.score));
    let rounds = [];
    let categories = null;
    const extra = {};

    if (gk === 'spoons') {
      extra.eliminations = spoonsEliminations(rec);
      if (extra.eliminations.length) {
        mode = 'eliminations';
        rounds = extra.eliminations.map((e, k) => ({ number: k + 1, label: 'Round ' + e.round, eliminated: e.player, deltas: null, running: null }));
      }
    } else if (gk === '7wonders') {
      const t = swTotals(rec);
      extra.coins = t.map((x) => x.coins);
      if (players.some((p) => p.scores)) {
        mode = 'categories';
        scores = t.map((x) => x.score);
        const keys = SW_CATS.filter((k) => players.some((p) => (k === 'science' ? p.science : p.scores && p.scores[k] != null)));
        categories = keys.map((k) => ({
          key: k, label: k[0].toUpperCase() + k.slice(1),
          values: players.map((p, i) => (k === 'science' ? t[i].scienceVp : k === 'treasury' ? t[i].treasuryVp : num(p.scores && p.scores[k])))
        }));
        if (keys.includes('treasury')) categories.push({ key: 'coins', label: 'Coins (tiebreak)', values: extra.coins, tiebreakOnly: true });
      }
    } else if (usableRounds(rec, gk)) {
      mode = 'rounds';
      const built = rebuildRounds(normalizeRounds(rec), n);
      const run = Array(n).fill(0);
      rounds = built.map((r, k) => {
        r.deltas.forEach((d, i) => { run[i] += d; });
        return { number: k + 1, index: k, label: roundLabel(gk, r, k, rec), by: typeof r.by === 'number' ? r.by : null, mode: r.mode || null,
          deltas: r.deltas.slice(), running: run.slice(), detail: roundDetail(gk, r), ts: r.ts || null };
      });
      const computed = run.slice();
      if (computed.some((s, i) => s !== scores[i])) notes.push('Round totals differ from the saved final scores; showing saved finals.');
    } else if (Array.isArray(rec.rounds) && rec.rounds.length) {
      notes.push('Round data is incomplete for this game; showing final scores only.');
    } else {
      notes.push('No round data saved for this game; showing final scores only.');
    }

    if (gk === 'catan' && hasCatanBreakdown(rec)) {
      categories = CATAN_CATS.map((c) => ({ key: c.key, label: c.label, vp: c.vp, values: players.map((p) => num(p.breakdown && p.breakdown[c.key])) }));
      if (mode === 'final_only') mode = 'categories';
    }

    const ranked = computePlacements(rec, gk, scores, extra);
    const outRows = players.map((p, i) => {
      const r = ranked[i];
      const o = { index: i, name: playerName(rec, p), userId: playerUserId(p), isGuest: !playerUserId(p) && !(p.members && p.members.some((m) => m.userId)),
        score: gk === 'spoons' ? r.score : scores[i], place: r.place, isWinner: r.isWinner };
      if (Array.isArray(p.members) && p.members.length) o.members = p.members.map((m) => ({ name: m.name, userId: m.userId || m.user_id || null }));
      if (gk === 'spoons') o.eliminatedRound = r.eliminatedRound;
      if (gk === '7wonders') { o.coins = extra.coins[i]; if (p.wonder) o.wonder = p.wonder; }
      if (gk === 'catan' && p.breakdown) o.breakdown = { ...p.breakdown };
      return o;
    });
    const placeMap = {};
    outRows.forEach((r) => { (placeMap[r.place] = placeMap[r.place] || []).push(r.name); });
    const placements = Object.keys(placeMap).map(Number).sort((a, b) => a - b).map((pl) => ({ place: pl, names: placeMap[pl], tied: placeMap[pl].length > 1 }));
    let winnerNames = outRows.filter((r) => r.isWinner).map((r) => r.name);
    let winnerText = '';
    // Read path: a 7 Wonders top-score tie with a missing coin count keeps the
    // stored flags and winner string. A unique leader, or a tie with a coin
    // count on every tied player, uses the official rule.
    if (gk === '7wonders' && !swTieCoinsComplete(players, scores, extra.coins || [])) {
      outRows.forEach((o, i) => { o.isWinner = storedSwFlag(players[i]); });
      winnerText = storedWinnerText(rec);
      winnerNames = winnerText
        ? winnerText.split(',').map((s) => s.trim()).filter(Boolean)
        : outRows.filter((r) => r.isWinner).map((r) => r.name);
    }

    return {
      gameKey: gk,
      gameName: rec.gameName || GAMES[gk].name,
      version: rec.version || null,
      variation: rec.variation_name || rec.variationName || (rec.variation && (rec.variation.name || rec.variation)) || rec.variation_key || rec.version || null,
      id: rec.id || rec.client_game_id || null,
      date: rec.endTime || rec.date || rec.ended_at || null,
      lowWins: gk === 'spoons' ? false : isLow(rec, gk),
      target: rec.target != null ? rec.target : null,
      mode,                       // 'rounds' | 'categories' | 'eliminations' | 'final_only'
      hasRounds: mode === 'rounds' || mode === 'eliminations',
      columns: outRows.map((r) => r.name),
      players: outRows,
      placements,
      rounds,
      categories,
      totals: outRows.map((r) => r.score),
      winnerNames,
      winner: winnerText || winnerNames.join(', '),
      edited: rec.meta && rec.meta.edited ? clone(rec.meta.edited) : null,
      notes
    };
  }

  // ======================= permissions =======================
  function canEditRecord(record, user) {
    const rec = record || {};
    // The server sets can_edit false when the deleted account recorded the game
    // (created_by is null). A local record has no created_by and no can_edit flag.
    if (rec.can_edit === false || rec.canEdit === false) return { canEdit: false, readOnly: true, reason: 'read_only' };
    const uid = user && (user.id || user.user_id || user.userId || (typeof user === 'string' ? user : null));
    const creator = rec.created_by || rec.createdBy || (rec.meta && rec.meta.created_by) || null;
    if (!creator) return { canEdit: true, readOnly: false, reason: 'local' };          // local-only record on this device
    if (uid && uid === creator) return { canEdit: true, readOnly: false, reason: 'creator' };
    const linked = uid && (rec.players || []).concat(rec.participants || []).some((p) =>
      playerUserId(p) === uid || (Array.isArray(p.members) && p.members.some((m) => (m.userId || m.user_id) === uid)));
    return { canEdit: false, readOnly: true, reason: linked ? 'linked_player' : 'not_creator' };
  }

  // ======================= recomputeRecord =======================
  /* edits:
       players:   [{ index, name?, score? }]   score only for final-only games (or adds a correction round)
       rounds:    [{ index, deltas?, entries?, delete? }]   entries = hearts/ohhell hand input; replayed through the module
       addRounds: [{ deltas, by?, label? }]
       categories:[{ index, key, value }]       catan breakdown keys / 7 Wonders score keys (+ 'coins', science.{tablets,compasses,gears,wilds})
       eliminationOrder: [names...]             spoons, first out first
       lowWins?, target?
     opts: { user, now, enforcePermission (default true when user given) } */
  function recomputeRecord(record, edits, opts) {
    edits = edits || {}; opts = opts || {};
    const errors = [], warnings = [], changes = [];
    let errorCode = null;
    if (!record || !Array.isArray(record.players)) return { ok: false, record: record, errors: ['Record has no players'], warnings, changes };
    stampFromOpts(record, opts);
    if (record.can_edit === false || record.canEdit === false) return refuse(record, 'read_only', 'This game is read-only');
    if (opts.user && opts.enforcePermission !== false) {
      const perm = canEditRecord(record, opts.user);
      if (!perm.canEdit) return { ok: false, record: record, errors: ['Only the game creator can edit this game (' + perm.reason + ')'], warnings, changes };
    }
    const rec = clone(record);
    const gk = gameKeyOf(rec);
    const n = rec.players.length;
    const storedDeleted = lockedSnapshots(record);
    const lockedIdx = new Set(storedDeleted.map((s) => s.pi));
    const oldNames = rec.players.map((p) => playerName(rec, p));
    const hadRounds = usableRounds(rec, gk);
    if (hadRounds) rec.rounds = normalizeRounds(rec);

    if (typeof edits.lowWins === 'boolean' && gk !== 'spoons') { rec.lowWins = edits.lowWins; changes.push('lowWins'); }
    if (edits.target !== undefined) { rec.target = edits.target == null || edits.target === '' ? null : num(edits.target); changes.push('target'); }

    // ---- names ----
    const scoreEdits = [];
    (edits.players || []).forEach((e) => {
      const p = rec.players[e.index];
      if (!p) { errors.push('Unknown player index ' + e.index); return; }
      const lockedMsg = lockedEditMessage(rec, e);
      if (lockedMsg) { errorCode = errorCode || 'seat_deleted'; errors.push(lockedMsg); return; }
      if (e.name != null && String(e.name).trim() !== oldNames[e.index]) {
        const nm = String(e.name).trim();
        if (!nm) errors.push('Name cannot be blank');
        else if (playerUserId(p)) errors.push(oldNames[e.index] + ' is a linked account; their name comes from their profile');
        else if (oldNames.some((o, i) => i !== e.index && o.toLowerCase() === nm.toLowerCase())) errors.push('Duplicate name: ' + nm);
        else { p.name = nm; if (p.display_name != null) p.display_name = nm; changes.push('rename:' + e.index); }
      }
      if (e.score != null) scoreEdits.push(e);
    });

    // ---- rounds ----
    if (gk === 'spoons') {
      if (edits.eliminationOrder) {
        const order = edits.eliminationOrder.map((x) => String(x).trim());
        const lower = rec.players.map((p) => playerName(rec, p).toLowerCase());
        const bad = order.filter((x) => !lower.includes(x.toLowerCase()));
        const dup = order.length !== new Set(order.map((x) => x.toLowerCase())).size;
        if (bad.length) errors.push('Unknown players in elimination order: ' + bad.join(', '));
        else if (dup) errors.push('A player can only be eliminated once');
        else if (order.length > n - 1) errors.push('At most ' + (n - 1) + ' eliminations (one player must remain)');
        else {
          const elim = order.map((x, k) => ({ player: rec.players[lower.indexOf(x.toLowerCase())].name, playerIndex: lower.indexOf(x.toLowerCase()), round: k + 1 }));
          rec.meta = rec.meta || {};
          rec.meta.spoons = { ...(rec.meta.spoons || {}), eliminations: elim, roundsPlayed: elim.length, finished: elim.length === n - 1 };
          rec.rounds = elim.map((e) => ({ ts: null, by: e.playerIndex, mode: 'spoons', prev: [], deltas: [], detail: { round: e.round, eliminated: e.player } }));
          changes.push('eliminations');
        }
      }
      if (scoreEdits.length) errors.push('Spoons scores come from the elimination order; edit that instead');
    } else if (gk === '7wonders') {
      (edits.categories || []).forEach((c) => {
        const p = rec.players[c.index];
        if (!p) { errors.push('Unknown player index ' + c.index); return; }
        if (lockedIdx.has(c.index)) { errorCode = errorCode || 'seat_deleted'; errors.push('A deleted player\'s score, result, and seat cannot be edited.'); return; }
        const v = num(c.value);
        if (c.key === 'coins') { p.scores = p.scores || {}; p.scores.treasury = v; }
        else if (/^science\./.test(c.key)) { p.science = p.science || {}; p.science[c.key.split('.')[1]] = v; }
        else if (SW_CATS.includes(c.key)) { p.scores = p.scores || {}; p.scores[c.key] = v; }
        else { errors.push('Unknown 7 Wonders category ' + c.key); return; }
        changes.push('cat:' + c.index + ':' + c.key);
      });
      if (scoreEdits.length && rec.players.some((p) => p.scores)) errors.push('7 Wonders totals come from categories; edit those instead');
      else scoreEdits.forEach((e) => { rec.players[e.index].score = num(e.score); changes.push('score:' + e.index); });
    } else {
      if (gk === 'catan') {
        (edits.categories || []).forEach((c) => {
          const p = rec.players[c.index];
          if (!p) { errors.push('Unknown player index ' + c.index); return; }
          if (lockedIdx.has(c.index)) { errorCode = errorCode || 'seat_deleted'; errors.push('A deleted player\'s score, result, and seat cannot be edited.'); return; }
          if (!CATAN_CATS.some((x) => x.key === c.key)) { errors.push('Unknown Catan category ' + c.key); return; }
          const v = num(c.value);
          if (v < 0) { errors.push('Catan counts cannot be negative'); return; }
          if ((c.key === 'longestRoad' || c.key === 'largestArmy') && v > 1) { errors.push(c.key + ' is 0 or 1'); return; }
          p.breakdown = { ...(p.breakdown || {}), [c.key]: v };
          changes.push('cat:' + c.index + ':' + c.key);
        });
        ['longestRoad', 'largestArmy'].forEach((k) => {
          if (rec.players.filter((p) => num(p.breakdown && p.breakdown[k]) > 0).length > 1) errors.push('Only one player can hold ' + k);
        });
      }
      const roundEdits = edits.rounds || [];
      const needsReplay = roundEdits.some((r) => r.entries) && (gk === 'hearts' || gk === 'ohhell');
      if ((roundEdits.length || (edits.addRounds || []).length) && !hadRounds) {
        errors.push('This game has no round data; edit final scores instead');
      } else if (hadRounds) {
        roundEdits.forEach((r) => {
          const cur = rec.rounds[r.index];
          if (!cur) { errors.push('Unknown round ' + r.index); return; }
          if (r.delete) { cur._delete = true; changes.push('delround:' + r.index); return; }
          if (r.deltas) {
            if (!Array.isArray(r.deltas) || r.deltas.length !== n || r.deltas.some((d) => !Number.isFinite(Number(d)))) { errors.push('Round ' + (r.index + 1) + ' needs ' + n + ' numeric scores'); return; }
            if ([...lockedIdx].some((i) => num(r.deltas[i]) !== num((cur.deltas || [])[i]))) { errorCode = errorCode || 'seat_deleted'; errors.push('A deleted player\'s score, result, and seat cannot be edited.'); return; }
            cur.deltas = r.deltas.map(num);
            if (cur.detail && Array.isArray(cur.detail.entries)) cur.detail.entries.forEach((en) => { if (en && typeof en.idx === 'number') { en.delta = cur.deltas[en.idx]; if ('net' in en) en.net = en.delta; } });
            cur.edited = true; changes.push('round:' + r.index);
          }
          if (r.entries) {
            if ([...lockedIdx].some((i) => JSON.stringify((r.entries || [])[i]) !== JSON.stringify((cur.entries || [])[i]))) { errorCode = errorCode || 'seat_deleted'; errors.push('A deleted player\'s score, result, and seat cannot be edited.'); return; }
            cur.entries = clone(r.entries); cur.edited = true; changes.push('entries:' + r.index);
          }
        });
        rec.rounds = rec.rounds.filter((r) => !r._delete);
        (edits.addRounds || []).forEach((a) => {
          if (!Array.isArray(a.deltas) || a.deltas.length !== n) { errors.push('New round needs ' + n + ' scores'); return; }
          if ([...lockedIdx].some((i) => num(a.deltas[i]) !== 0)) { errorCode = errorCode || 'seat_deleted'; errors.push('A deleted player\'s score, result, and seat cannot be edited.'); return; }
          rec.rounds.push({ ts: opts.now || new Date().toISOString(), by: typeof a.by === 'number' ? a.by : null, mode: 'manual', deltas: a.deltas.map(num), detail: a.label ? { label: a.label } : null, edited: true });
          changes.push('addround');
        });
        if (needsReplay && !errors.length) replayCardGame(rec, gk, errors, warnings);
        // direct score edits on a game with rounds -> correction round so history stays consistent
        if (scoreEdits.length && !errors.length) {
          const cur = sumRounds(rec.rounds, n);
          const deltas = Array(n).fill(0);
          scoreEdits.forEach((e) => { deltas[e.index] = num(e.score) - cur[e.index]; });
          if (deltas.some(Boolean)) { rec.rounds.push({ ts: opts.now || new Date().toISOString(), by: null, mode: 'edit_adjustment', deltas, detail: { reason: 'final score edited' }, edited: true }); warnings.push('Added a score-correction round so round totals match the edited finals'); changes.push('adjustment'); }
        }
      } else {
        scoreEdits.forEach((e) => {
          if (!Number.isFinite(Number(e.score))) { errors.push('Score must be a number'); return; }
          rec.players[e.index].score = num(e.score); changes.push('score:' + e.index);
        });
      }
    }

    if (errors.length) {
      const out = { ok: false, record: clone(record), errors, warnings, changes: [] };
      if (errorCode) out.error = errorCode;
      return out;
    }

    // ---- recompute totals ----
    let scores = rec.players.map((p) => num(p.score));
    const extra = {};
    if (gk === 'spoons') extra.eliminations = spoonsEliminations(rec);
    else if (gk === '7wonders') {
      const L = SW();
      if (L && rec.players.some((p) => p.scores)) {
        rec.players.forEach((p) => { const c = L.swComputePlayerTotal(p, rec.expansions || (rec.meta && rec.meta.expansions)); p.score = c.total; p.coins = c.coins; p.tiebreakCoins = c.coins; p.treasuryVp = c.treasuryVp; p.scienceVp = c.scienceVp; });
      }
      scores = rec.players.map((p) => num(p.score));
      extra.coins = rec.players.map((p) => {
        const fromLedger = p.scores && p.coins != null && p.coins !== '' && Number.isFinite(Number(p.coins));
        const c = fromLedger ? Number(p.coins) : swCoinOf(p);
        if (c !== null) { p.coins = c; p.tiebreakCoins = c; }
        return c;
      });
    } else if (usableRounds(rec, gk)) {
      rec.rounds = rebuildRounds(rec.rounds, n);
      scores = sumRounds(rec.rounds, n);
      if (gk === 'catan' && (edits.categories || []).length) {
        // breakdown edits: rounds kept as history, final VP follows the breakdown via a correction round
        const target = rec.players.map((p) => catanScore(p.breakdown));
        const d = target.map((t, i) => t - scores[i]);
        if (d.some(Boolean)) { rec.rounds.push({ ts: opts.now || new Date().toISOString(), by: null, mode: 'edit_adjustment', prev: scores.slice(), deltas: d, detail: { reason: 'breakdown edited' }, edited: true }); scores = target; warnings.push('Added a score-correction round to match the edited breakdown'); }
      }
    } else if (gk === 'catan' && hasCatanBreakdown(rec)) {
      scores = rec.players.map((p) => catanScore(p.breakdown));
    }

    if (storedDeleted.length && gk !== 'spoons') storedDeleted.forEach((s) => { scores[s.pi] = s.score; });
    const ranked = computePlacements(rec, gk, scores, extra);
    const keepStoredSw = gk === '7wonders' && !swTieCoinsComplete(rec.players, scores, extra.coins || []);
    // A deleted seat's stored score is not rewritten, including when another
    // seat's edit would move points onto it (a shared hand or a team total).
    if (storedDeleted.length && storedDeleted.some((s) => num(gk === 'spoons' ? ranked[s.pi].score : scores[s.pi]) !== num(s.score))) {
      return refuse(clone(record), 'seat_deleted', 'A deleted player\'s score, result, and seat cannot be edited.');
    }
    // Placement uses the frozen score. A locked non-winner who would now finish
    // first is refused (that would publish no honest winner). A locked winner
    // who is tied or outranked stays a winner, and the other seat can too.
    // (7 Wonders with an incomplete coin tiebreak keeps the stored winner flags, so judge those flags there.)
    if (storedDeleted.some((s) => !s.is_winner && !!(keepStoredSw ? storedSwFlag((record.players || [])[s.pi]) : ranked[s.pi].isWinner))) {
      return refuse(clone(record), 'seat_deleted', 'This edit would change the deleted player\'s recorded result.');
    }
    rec.players.forEach((p, i) => {
      p.score = gk === 'spoons' ? ranked[i].score : scores[i];
      p.place = ranked[i].place;
      p.isWinner = keepStoredSw ? storedSwFlag((record.players || [])[i]) : ranked[i].isWinner;
      if (gk === 'spoons') p.eliminatedRound = ranked[i].eliminatedRound;
    });
    // Winner recompute may change other seats. The deleted seat's is_winner
    // stays exactly as stored, and every row still receives a boolean later.
    if (storedDeleted.length) {
      const seen = new Set();
      storedDeleted.forEach((s) => {
        if (seen.has(s.pi)) return;
        seen.add(s.pi);
        const p = rec.players[s.pi];
        if (!p) return;
        p.score = s.score;
        p.isWinner = s.is_winner;
        p.is_winner = s.is_winner;
      });
    }
    let winnerNames;
    if (keepStoredSw) {
      const stored = storedWinnerText(record);
      const fromFlags = rec.players.filter((p) => p.isWinner).map((p) => playerName(rec, p));
      rec.winner = stored || fromFlags.join(', ');
      winnerNames = stored ? stored.split(',').map((s) => s.trim()).filter(Boolean) : fromFlags;
    } else {
      const winners = rec.players.filter((p) => p.isWinner);
      winnerNames = winners.map((p) => (gk === 'nertz' && Array.isArray(p.members) && p.members.length ? (p.name || p.members.map((m) => m.name).join(' & ')) : playerName(rec, p)));
      rec.winner = winnerNames.join(', ');
    }
    rec.winnerNames = winnerNames;
    if (rec.winner_names) rec.winner_names = winnerNames.slice();
    if (rec.summary && rec.summary.winner_names) rec.summary.winner_names = winnerNames.slice();

    // renames inside round details
    rec.players.forEach((p, i) => {
      const nm = playerName(rec, p);
      if (nm === oldNames[i]) return;
      (rec.rounds || []).forEach((r) => {
        if (r.detail && Array.isArray(r.detail.entries)) r.detail.entries.forEach((en) => { if (en && en.idx === i) en.name = nm; });
        if (r.detail && r.detail.eliminated === oldNames[i]) r.detail.eliminated = nm;
        if (r.dealerName === oldNames[i]) r.dealerName = nm;
      });
      if (rec.meta && rec.meta.spoons && Array.isArray(rec.meta.spoons.eliminations)) rec.meta.spoons.eliminations.forEach((e) => { if (e.player === oldNames[i]) e.player = nm; });
    });
    if (gk === 'spoons') {
      rec.meta = rec.meta || {};
      rec.meta.spoons = { ...(rec.meta.spoons || {}), placements: rec.players.map((p) => ({ name: p.name, place: p.place })) };
    }

    // shared participants mirror
    if (Array.isArray(rec.participants)) {
      rec.participants.forEach((pp, k) => {
        const p = rec.players[k];
        if (!p || (Array.isArray(p.members) && p.members.length)) return;
        pp.score = p.score; pp.is_winner = !!p.isWinner;
        if (p.deleted_at != null && (pp.deleted_at == null || pp.deleted_at === '')) pp.deleted_at = p.deleted_at;
        if (!pp.user_id && !isDeletedSeat(p) && !isDeletedSeat(pp)) pp.display_name = playerName(rec, p);
      });
      if (gk === 'nertz') syncNertzParticipants(rec);
    }

    rec.meta = rec.meta || {};
    const uid = opts.user && (opts.user.id || opts.user.user_id || opts.user.userId || (typeof opts.user === 'string' ? opts.user : null));
    if (changes.length) {
      const prevCount = rec.meta.edited ? num(rec.meta.edited.count) : 0;
      rec.meta.edited = { at: opts.now || new Date().toISOString(), by: uid || null, count: prevCount + 1 };
    }
    return { ok: true, record: rec, errors, warnings, changes };
  }

  function syncNertzParticipants(rec) {
    rec.participants.forEach((pp) => {
      const team = rec.players.find((p) => Array.isArray(p.members) && p.members.some((m) => (m.userId && m.userId === pp.user_id) || m.name === pp.name || m.name === pp.display_name));
      if (team) { pp.score = team.score; pp.is_winner = team.isWinner; }
    });
  }

  // Hearts / Oh Hell: replay every hand through the scoring module so moon shots,
  // exact bids and house rules stay correct after an entry edit.
  function replayCardGame(rec, gk, errors, warnings) {
    const M = gk === 'hearts' ? Hearts() : OhHell();
    if (!M) { errors.push('Scoring module for ' + gk + ' is not loaded'); return; }
    const missing = rec.rounds.findIndex((r) => !Array.isArray(r.entries));
    if (missing >= 0) { errors.push('Round ' + (missing + 1) + ' has no hand details, so it cannot be replayed; edit its scores instead'); return; }
    const base = { houseRules: rec.houseRules, ohHellRules: rec.ohHellRules, meta: rec.meta && rec.meta.houseRules ? { houseRules: rec.meta.houseRules } : undefined, rules: rec.rules, scoringOverrides: rec.scoringOverrides, target: rec.target, lowWins: rec.lowWins,
      schedule: rec.schedule, initialDealer: rec.initialDealer, variation: rec.variation, version: rec.version };
    Object.keys(base).forEach((k) => base[k] === undefined && delete base[k]);
    const st = M.initState(rec.players.map((p) => ({ name: playerName(rec, p) })), base);
    const out = [];
    for (let k = 0; k < rec.rounds.length; k++) {
      const r = rec.rounds[k];
      let res;
      if (gk === 'hearts') {
        res = M.scoreHand(st, r.entries.map((e) => ({ hearts: e.hearts, queenOfSpades: e.queenOfSpades, jackOfDiamonds: e.jackOfDiamonds, shotMoon: e.shotMoon, overridePoints: e.overridePoints })), { force: true, allowOverride: true });
      } else {
        const o = {}; if (r.cardsDealt) o.cardsDealt = r.cardsDealt; if (r.dealerIndex != null) o.dealerIndex = r.dealerIndex; if (r.trump) o.trump = r.trump;
        res = M.scoreRound(st, r.entries.map((e) => ({ bid: e.bid, tricksWon: e.tricksWon })), { ...o, enforceScrewTheDealer: false });
      }
      if (res && res.ok === false) { errors.push('Round ' + (k + 1) + ': ' + (res.error || 'invalid')); return; }
      const nr = st.rounds[st.rounds.length - 1];
      out.push({ ...nr, edited: r.edited || undefined });
    }
    rec.rounds = out;
    if (gk === 'hearts') rec.hands = out.slice();
    rec.players.forEach((p, i) => {
      ['moonShots', 'queenHits', 'exactHits'].forEach((k) => { if (st.players[i][k] != null) p[k] = st.players[i][k]; });
    });
  }

  // ======================= shared save helper =======================
  // Shape for social_auth saveSharedGame / an UPDATE of score_history + game_participants.
  function lockedParticipantRow(snap) {
    const row = {
      seat_order: snap.seat_order,
      user_id: snap.user_id ?? null,
      display_name: snap.display_name,
      score: snap.score,
      is_winner: !!snap.is_winner
    };
    if (snap.id != null) row.id = snap.id;
    if (snap.deleted_at != null) row.deleted_at = snap.deleted_at;
    return row;
  }
  function buildSharedEdit(before, after) {
    stampFromOpts(before, null);
    stampFromOpts(after, null);
    const snaps = lockedSnapshots(before || {});
    // The server deletes a participant row left out of the payload. A deleted
    // seat is put back with its stored score, is_winner, and seat_order.
    const omitted = snaps.length > lockedSnapshots(after || {}).length;
    const rec = clone(after || {});
    if (snaps.length && before) {
      rec.players = mergeLockedList(before.players, rec.players);
      restoreRosters(rec, before);
    }
    const gk = gameKeyOf(rec);
    const payload = clone(rec);
    ['id', 'client_game_id', 'group_name', 'participants'].forEach((k) => delete payload[k]);
    const used = new Set();
    const takeSnap = (seat) => {
      const idx = snaps.findIndex((s, i) => !used.has(i) && (sameSeat(s.member || s.seat, seat) || sameSeat(s.player, seat)));
      if (idx < 0) return null;
      used.add(idx);
      return snaps[idx];
    };
    const participants = [];
    let seat = 0;
    (rec.players || []).forEach((p) => {
      if (Array.isArray(p.members) && p.members.length) {
        p.members.forEach((m) => {
          const snap = (isDeletedSeat(m) || isDeletedSeat(p)) ? takeSnap(m) || takeSnap(p) : null;
          if (snap) participants.push(lockedParticipantRow(snap));
          else participants.push({ seat_order: seat, user_id: m.userId || m.user_id || null, display_name: m.name, score: p.score, is_winner: !!p.isWinner });
          seat += 1;
        });
      } else {
        const snap = isDeletedSeat(p) ? takeSnap(p) : null;
        if (snap) participants.push(lockedParticipantRow(snap));
        else participants.push({ seat_order: seat, user_id: playerUserId(p), display_name: playerName(rec, p), score: num(p.score), is_winner: !!p.isWinner });
        seat += 1;
      }
    });
    let restored = false;
    snaps.forEach((s, i) => {
      if (used.has(i)) return;
      restored = true;
      participants.push(lockedParticipantRow(s));
    });
    const prevWinner = before ? (before.winner || '') : null;
    const result = {
      game_id: rec.id || null,
      client_game_id: rec.client_game_id || (before && before.client_game_id) || null,
      game: { game_type: gk, winner: rec.winner || '', target: rec.target != null ? rec.target : null, payload },
      participants,
      winnerChanged: before ? prevWinner !== (rec.winner || '') : true
    };
    const teamGame = (rec.players || []).some((p) => Array.isArray(p.members) && p.members.length);
    if (!teamGame && snaps.length) {
      // Player order, same join as recomputeRecord. A locked winner left out of
      // the string makes update_game_record return invalid_payload.
      const names = participants.filter((p) => p.is_winner).map((p) => p.display_name);
      const have = String(result.game.winner || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      const missing = names.filter((n) => n && have.indexOf(String(n).trim().toLowerCase()) < 0);
      if (missing.length || have.length !== names.length) {
        result.game.winner = names.join(', ');
        if (payload && typeof payload === 'object') payload.winner = result.game.winner;
        result.winnerChanged = before ? String(before.winner || '') !== result.game.winner : true;
      }
    }
    if (omitted || restored) {
      result.ok = false;
      result.error = 'seat_deleted';
      result.errors = ['A deleted player cannot be removed from the game.'];
    }
    return result;
  }

  const api = { GAMES, CATAN_CATS, gameKeyOf, describeRecord, recomputeRecord, canEditRecord, canEditSeat, isDeletedSeat, stampDeletedAt, applyServerLock, reassignSeat, relinkSeat, buildSharedEdit };
  global.TallyItRecordTools = api;
  // Convenience aliases requested by Score Tracker UI
  function roundsFor(record) {
    const d = describeRecord(record);
    const rows = d.mode === 'eliminations'
      ? d.rounds.map((r) => ({ label: r.label, cells: d.players.map((p) => (p.name === r.eliminated ? 'Out' : '')), eliminated: r.eliminated }))
      : d.mode === 'categories' && d.categories
        ? d.categories.map((c) => ({ label: c.label, cells: c.values.slice(), key: c.key, tiebreakOnly: !!c.tiebreakOnly }))
        : d.rounds.map((r) => ({ label: r.label, cells: r.deltas.slice(), running: r.running.slice(), index: r.index, detail: r.detail }));
    return { columns: d.columns, rows, totals: d.totals, placements: d.placements, mode: d.mode, notes: d.notes, describe: d };
  }
  global.TallyItScoring = Object.assign(global.TallyItScoring || {}, { roundsFor, recompute: recomputeRecord, describeRecord, canEditRecord, canEditSeat, isDeletedSeat, stampDeletedAt, applyServerLock });
  api.roundsFor = roundsFor;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
