/* ==========================================================================
   Score Tracker — Carcassonne scoring module
   ==========================================================================
   Pure scoring + undo for the live final-score tally and for per-feature
   entries. No DOM. Exposes `global.CarcassonneLogic` plus `carcUndo` and
   `carcCanUndo` (engine.js replaces the two window copies with wrappers
   that use the open game, persist, and re-render).

   How scores are recorded
   -----------------------
   The live board (v26.2) is a final tally: each player has one integer
   total, typed into the score box. It does not store cities, roads,
   cloisters, or fields, and it had no history. This module records every
   scoring action on the game object:

     - feature   city | road | cloister | field   (points added to one player)
     - final     absolute total from the tally, or additive end-of-game points
     - turn      one generic-pad commit (possibly several feature parts)
     - reset     every total back to 0

   One undo step restores every player's total to the snapshot taken just
   before that action. Typing a tally (coalesce: true until the field
   commits) is one step, not one step per digit.

   The stack is `game.undoStack`, capped at `global.MAX_UNDO_STACK` when
   that is a positive number, otherwise 60 (same cap as 7 Wonders;
   SevenWondersLogic does not export its constant). `game.carcLog` is the
   matching action list. Both live on the game, which Carcassonne already
   persists (gst_active / TallyItSessions), so undo survives a reload.
   `carcNormalize` keeps the stack and only clears the in-progress typing
   key. `carcBeginNewGame` / `carcNewGame` clear the stack. Undo does
   nothing when the stack is empty, so scores never move past the oldest
   kept snapshot (the start of the game, unless the cap has dropped older
   steps).
   ========================================================================== */

(function (global) {
  'use strict';

  const GAME_TYPE = 'carcassonne';
  const DEFAULT_UNDO_CAP = 60;
  const SCORE_MIN = 0;
  const SCORE_MAX = 9999;

  const FEATURES = ['city', 'road', 'cloister', 'field', 'final'];
  const FEATURE_ALIASES = {
    city: 'city',
    cities: 'city',
    road: 'road',
    roads: 'road',
    cloister: 'cloister',
    cloisters: 'cloister',
    monastery: 'cloister',
    monasteries: 'cloister',
    field: 'field',
    fields: 'field',
    farm: 'field',
    farms: 'field',
    final: 'final',
    'final scoring': 'final',
    final_scoring: 'final',
    'ca-cit': 'city',
    'ca-road': 'road',
    'ca-mon': 'cloister',
    'ca-field': 'field',
    'ca-ext': 'final'
  };

  function stackCap() {
    const raw = typeof globalThis !== 'undefined' ? Number(globalThis.MAX_UNDO_STACK) : NaN;
    if (Number.isFinite(raw) && raw >= 1) return Math.floor(raw);
    return DEFAULT_UNDO_CAP;
  }

  // Same clamp as engine.ccClamp: finite numbers win, otherwise digits only, then 0..9999.
  function clampScore(v) {
    const raw = String(v ?? '').trim();
    const x = Number(raw);
    const n = Number.isFinite(x) ? Math.floor(x) : Math.floor(Number(String(raw).replace(/[^0-9]/g, '')) || 0);
    return Math.max(SCORE_MIN, Math.min(SCORE_MAX, n));
  }

  function truncInt(v) {
    const n = Number(v);
    return Number.isFinite(n) ? Math.trunc(n) : 0;
  }

  function carcScores(game) {
    if (!game || !Array.isArray(game.players)) return [];
    return game.players.map((p) => clampScore(p && p.score));
  }

  function carcEnsure(game) {
    if (!game || typeof game !== 'object') return null;
    if (!Array.isArray(game.players)) game.players = [];
    if (!Array.isArray(game.rounds)) game.rounds = [];
    if (!Array.isArray(game.undoStack)) game.undoStack = [];
    if (!Array.isArray(game.carcLog)) game.carcLog = [];
    game.players.forEach((p) => {
      if (!p || typeof p !== 'object') return;
      p.score = clampScore(p.score);
    });
    return game;
  }

  // Reload path: keep undoStack / carcLog, end any open typing session.
  function carcNormalize(game) {
    const g = carcEnsure(game);
    if (!g) return null;
    delete g._carcCoalesce;
    return g;
  }

  function carcBeginNewGame(game) {
    const g = carcEnsure(game);
    if (!g) return null;
    g.undoStack = [];
    g.carcLog = [];
    delete g._carcCoalesce;
    return g;
  }

  function playerFrom(input) {
    if (typeof input === 'string') {
      const name = input.trim();
      if (name) return { name, score: 0 };
    }
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      const name = String(input.name || '').trim();
      if (!name) return null;
      const p = { name, score: clampScore(input.score || 0) };
      if (input.color) p.color = input.color;
      if (input.userId) p.userId = input.userId;
      if (input.isSelf) p.isSelf = true;
      return p;
    }
    return null;
  }

  function carcNewGame(players, opts) {
    const options = opts || {};
    const list = Array.isArray(players) ? players : [];
    const game = {
      id: options.id || ('carcassonne_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)),
      type: GAME_TYPE,
      gameName: 'Carcassonne',
      version: options.version || 'Classic (current scoring)',
      low: false,
      startTime: options.startTime || new Date().toISOString(),
      endTime: null,
      winner: null,
      players: [],
      rounds: [],
      undoStack: [],
      carcLog: []
    };
    list.forEach((input) => {
      const p = playerFrom(input);
      if (p) game.players.push(p);
    });
    return game;
  }

  function resolvePlayer(game, player) {
    if (!game || !Array.isArray(game.players)) return -1;
    if (typeof player === 'number' && Number.isInteger(player)) {
      return game.players[player] ? player : -1;
    }
    if (typeof player === 'string' && /^\d+$/.test(player.trim())) {
      const i = Number(player.trim());
      if (game.players[i]) return i;
    }
    const name = String(player ?? '').trim().toLowerCase();
    if (!name) return -1;
    return game.players.findIndex((p) => String(p && p.name || '').trim().toLowerCase() === name);
  }

  function normalizeFeature(feature) {
    const key = String(feature ?? '').trim().toLowerCase();
    return FEATURE_ALIASES[key] || null;
  }

  function remember(game, entry) {
    game.undoStack.push({
      scores: game.players.map((p) => clampScore(p && p.score)),
      rounds: JSON.parse(JSON.stringify(game.rounds || []))
    });
    game.carcLog.push(entry);
    const cap = stackCap();
    while (game.undoStack.length > cap) {
      game.undoStack.shift();
      if (game.carcLog.length > game.undoStack.length) game.carcLog.shift();
    }
  }

  function endTyping(game) {
    delete game._carcCoalesce;
  }

  function result(game, extra) {
    return Object.assign({ ok: true, scores: carcScores(game), remaining: game.undoStack.length }, extra || {});
  }

  function carcScoreFeature(game, player, feature, points) {
    const g = carcEnsure(game);
    if (!g) return { ok: false, error: 'No game' };
    const idx = resolvePlayer(g, player);
    if (idx < 0) return { ok: false, error: 'Unknown player', scores: carcScores(g) };
    const feat = normalizeFeature(feature);
    if (!feat) return { ok: false, error: 'Unknown feature', scores: carcScores(g) };
    const pts = truncInt(points);
    if (!pts) return { ok: false, unchanged: true, error: 'No points', scores: carcScores(g) };
    const before = clampScore(g.players[idx].score);
    const next = clampScore(before + pts);
    if (next === before) return { ok: false, unchanged: true, scores: carcScores(g) };
    endTyping(g);
    const entry = {
      kind: feat === 'final' ? 'final' : 'feature',
      feature: feat,
      playerIdx: idx,
      playerName: g.players[idx].name,
      points: pts,
      applied: next - before,
      mode: 'add'
    };
    remember(g, entry);
    g.players[idx].score = next;
    return result(g, { entry });
  }

  function carcSetFinalScore(game, player, total, opts) {
    const g = carcEnsure(game);
    if (!g) return { ok: false, error: 'No game' };
    const idx = resolvePlayer(g, player);
    if (idx < 0) return { ok: false, error: 'Unknown player', scores: carcScores(g) };
    const v = clampScore(total);
    const coalesce = !!(opts && opts.coalesce);
    const key = 'final:' + idx;
    const open = g._carcCoalesce === key;
    const current = clampScore(g.players[idx].score);
    if (open) {
      if (current !== v) {
        g.players[idx].score = v;
        const last = g.carcLog[g.carcLog.length - 1];
        const base = g.undoStack.length ? g.undoStack[g.undoStack.length - 1].scores[idx] : current;
        if (last && last.kind === 'final' && last.mode === 'set' && last.playerIdx === idx) {
          last.points = v;
          last.applied = v - clampScore(base);
        }
      }
      if (!coalesce) endTyping(g);
      const last = g.carcLog[g.carcLog.length - 1] || null;
      return result(g, { entry: last, coalesced: true, unchanged: current === v });
    }
    if (current === v) return result(g, { unchanged: true, entry: null });
    const entry = {
      kind: 'final',
      feature: 'final',
      playerIdx: idx,
      playerName: g.players[idx].name,
      points: v,
      applied: v - current,
      mode: 'set'
    };
    remember(g, entry);
    g.players[idx].score = v;
    if (coalesce) g._carcCoalesce = key;
    else endTyping(g);
    return result(g, { entry });
  }

  function featuresFromDetail(detail, by) {
    if (!detail || typeof detail !== 'object') return [];
    const out = [];
    Object.keys(detail).forEach((key) => {
      const feat = normalizeFeature(key);
      const pts = truncInt(detail[key]);
      if (!feat || !pts) return;
      out.push({ feature: feat, playerIdx: typeof by === 'number' ? by : null, points: pts });
    });
    return out;
  }

  function carcApplyTurn(game, deltas, meta) {
    const g = carcEnsure(game);
    if (!g) return { ok: false, error: 'No game' };
    const info = meta || {};
    const prev = carcScores(g);
    const d = g.players.map((_, i) => truncInt(deltas && deltas[i]));
    if (d.every((n) => !n)) return result(g, { ok: false, unchanged: true, entry: null });
    endTyping(g);
    const features = featuresFromDetail(info.detail, info.by);
    const entry = {
      kind: 'turn',
      feature: features.length === 1 ? features[0].feature : null,
      features,
      playerIdx: typeof info.by === 'number' ? info.by : null,
      deltas: d.slice(),
      mode: info.mode || 'turn'
    };
    remember(g, entry);
    g.players.forEach((p, i) => { p.score = clampScore(prev[i] + d[i]); });
    g.rounds.push({
      ts: new Date().toISOString(),
      by: typeof info.by === 'number' ? info.by : null,
      mode: entry.mode,
      prev,
      deltas: g.players.map((p, i) => clampScore(p.score) - prev[i]),
      detail: info.detail || null
    });
    return result(g, { entry });
  }

  function carcResetScores(game) {
    const g = carcEnsure(game);
    if (!g) return { ok: false, error: 'No game' };
    if (!g.players.some((p) => clampScore(p.score) !== 0)) {
      return result(g, { ok: false, unchanged: true, entry: null });
    }
    endTyping(g);
    const entry = { kind: 'reset', feature: null, playerIdx: null, points: 0, mode: 'reset' };
    remember(g, entry);
    g.players.forEach((p) => { p.score = 0; });
    return result(g, { entry });
  }

  function restoreSnapshot(game, snap) {
    if (!snap || !Array.isArray(snap.scores)) return;
    game.players.forEach((p, i) => {
      if (snap.scores[i] !== undefined) p.score = clampScore(snap.scores[i]);
    });
    if (Array.isArray(snap.rounds)) game.rounds = snap.rounds;
  }

  function legacyRoundUndo(game) {
    if (!Array.isArray(game.rounds) || !game.rounds.length) return null;
    const last = game.rounds[game.rounds.length - 1];
    if (!last || !Array.isArray(last.prev)) return null;
    game.rounds.pop();
    game.players.forEach((p, i) => {
      if (last.prev[i] !== undefined) p.score = clampScore(last.prev[i]);
      else p.score = clampScore(clampScore(p.score) - truncInt(last.deltas && last.deltas[i]));
    });
    return {
      kind: 'turn',
      feature: null,
      mode: last.mode || 'turn',
      legacy: true,
      deltas: last.deltas || null,
      playerIdx: typeof last.by === 'number' ? last.by : null
    };
  }

  function carcCanUndo(game) {
    if (!game || typeof game !== 'object') return false;
    if (Array.isArray(game.undoStack) && game.undoStack.length > 0) return true;
    if (Array.isArray(game.carcLog) && game.carcLog.length > 0) return false;
    return Array.isArray(game.rounds) && game.rounds.some((r) => r && Array.isArray(r.prev));
  }

  function carcUndo(game) {
    const g = carcEnsure(game);
    if (!g) return { ok: false, remaining: 0, scores: [], entry: null };
    if (g.undoStack.length) {
      const snap = g.undoStack.pop();
      const entry = g.carcLog.length ? g.carcLog.pop() : null;
      restoreSnapshot(g, snap);
      endTyping(g);
      return result(g, { entry });
    }
    if (g.carcLog.length) return result(g, { ok: false, entry: null });
    const entry = legacyRoundUndo(g);
    if (!entry) return result(g, { ok: false, entry: null });
    endTyping(g);
    return result(g, { entry, remaining: g.rounds.length });
  }

  const api = {
    GAME_TYPE,
    DEFAULT_UNDO_CAP,
    FEATURES,
    clampScore,
    carcScores,
    carcEnsure,
    carcNormalize,
    carcBeginNewGame,
    carcNewGame,
    carcScoreFeature,
    carcSetFinalScore,
    carcApplyTurn,
    carcResetScores,
    carcUndo,
    carcCanUndo
  };

  global.CarcassonneLogic = api;
  // Engine.js overwrites these two on window so the Undo pill needs no game argument.
  global.carcUndo = carcUndo;
  global.carcCanUndo = carcCanUndo;

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
