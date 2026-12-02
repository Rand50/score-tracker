/* TallyIt v28 sweep (UI): the ONLY place the UI calls Scoring's undo and log-sheet APIs. Rename a hook here and nothing else changes.
   Undo (Rand's pick UI-007 B: Undo is the 4th dock slot on every game). Contract agreed with Score Tracker Scoring (scoring/v28-undo-log):
     window.TallyDockUndo.canUndo(gameKey) -> boolean    window.TallyDockUndo.undo(gameKey) -> true when something was undone (Scoring re-renders the game itself)
     document event 'tally:undo-change'  detail { game, canUndo }
     gameKey = the game's existing tracker type key (currentGame.type: catan, 7wonders, flip7, carcassonne, ohhell, hearts, nertz, rummikub, qwirkle, spoons, other).
     Unknown key -> false, never throws. TallyDockUndo missing -> the slot stays visible and disabled.
   Log sheet (UI-009 A: two buttons, Log game and Keep playing):
     window.TallyLogSheet.logGame()     the existing log / save path, unchanged
     window.TallyLogSheet.keepPlaying() closes the sheet, no state change
     Fallbacks while TallyLogSheet is absent: v21ConfirmSaveAndFinish() and closeEndGameModal(). */
(function (global) {
  'use strict';
  var doc = document;
  function api() { var u = global.TallyDockUndo; return u && typeof u.canUndo === 'function' && typeof u.undo === 'function' ? u : null; }
  function canUndo(key) { var u = api(); if (!u || !key) return false; try { return u.canUndo(key) === true; } catch (_) { return false; } }
  function undo(key) { var u = api(); if (!u || !key) return false; try { return u.undo(key) === true; } catch (_) { return false; } }
  function onUndoChange(fn) { doc.addEventListener('tally:undo-change', function (e) { var d = (e && e.detail) || {}; fn(d.game, d.canUndo === true); }); }
  function logApi() { var l = global.TallyLogSheet; return l && typeof l.logGame === 'function' ? l : null; }
  function logGame(opts) { var l = logApi(); if (l) return opts ? l.logGame(opts) : l.logGame(); return typeof global.v21ConfirmSaveAndFinish === 'function' ? global.v21ConfirmSaveAndFinish() : null; }
  function keepPlaying() { var l = global.TallyLogSheet; if (l && typeof l.keepPlaying === 'function') return l.keepPlaying(); return typeof global.closeEndGameModal === 'function' ? global.closeEndGameModal() : null; }
  global.TallyItV28Hooks = { hasUndo: function () { return !!api(); }, canUndo: canUndo, undo: undo, onUndoChange: onUndoChange, logGame: logGame, keepPlaying: keepPlaying };
})(window);
