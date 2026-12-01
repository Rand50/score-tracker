/* TallyIt dock undo hook (window.TallyDockUndo).
   UI's 4th dock slot calls canUndo(gameKey) / undo(gameKey).
   gameKey is the open game's type, the same string stored on the tracker state.
   The event name lives in EVENT_NAME only, so a rename is a one-line change. */
(function (global) {
  'use strict';

  const EVENT_NAME = 'tally:undo-change';
  const registry = Object.create(null);

  function keyOf(gameKey) {
    return gameKey == null ? '' : String(gameKey);
  }

  function entry(gameKey) {
    return registry[keyOf(gameKey)] || null;
  }

  function canUndo(gameKey) {
    const e = entry(gameKey);
    if (!e || typeof e.canUndo !== 'function') return false;
    try { return e.canUndo() === true; } catch (_) { return false; }
  }

  function notify(gameKey) {
    const detail = { game: keyOf(gameKey), canUndo: canUndo(gameKey) };
    const doc = global.document;
    if (!doc || typeof doc.dispatchEvent !== 'function') return detail;
    const Ctor = typeof global.CustomEvent === 'function' ? global.CustomEvent : null;
    if (!Ctor) return detail;
    try { doc.dispatchEvent(new Ctor(EVENT_NAME, { detail: detail })); } catch (_) {}
    return detail;
  }

  function register(gameKey, handlers) {
    const key = keyOf(gameKey);
    if (!key) return false;
    const can = handlers && handlers.canUndo;
    const undoFn = handlers && handlers.undo;
    if (typeof can !== 'function' || typeof undoFn !== 'function') return false;
    registry[key] = { canUndo: can, undo: undoFn };
    notify(key);
    return true;
  }

  function undo(gameKey) {
    const e = entry(gameKey);
    if (!e || typeof e.undo !== 'function') return false;
    let did = false;
    try { did = e.undo() === true; } catch (_) { did = false; }
    notify(gameKey);
    return did;
  }

  const api = { register: register, canUndo: canUndo, undo: undo, notify: notify };
  global.TallyDockUndo = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
