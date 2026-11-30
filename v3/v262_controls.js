/* TallyIt v26.2: one uniform Leave / Log / Delete bottom dock for EVERY game's scoring screen, plus iPhone standalone
   safe-area fallback.
   Leave  -> Play (the game stays in In Progress, nothing is lost)           [same as the old per-game Play/Games buttons]
   Log    -> the universal End Game sheet (Save & Finish writes History; Keep Open; Discard) [same as the old per-game End/Finish]
   Delete -> its own confirm sheet, then discardGame() (never touches History) */
(function (global) {
  'use strict';
  var doc = document, root = doc.documentElement;
  function byId(id) { return doc.getElementById(id); }
  function st() { try { return global.ScoreTracker && global.ScoreTracker.getState ? global.ScoreTracker.getState() : null; } catch (_) { return null; } }
  function cur() { var s = st(); return s && s.currentGame ? s.currentGame : null; }
  function gameName(g) {
    var games = (global.ScoreTracker && global.ScoreTracker.GAMES) || [];
    for (var i = 0; i < games.length; i++) if (games[i].id === g.type) return games[i].name;
    return 'Game';
  }
  function activeViewId() { var v = doc.querySelector('#app-shell .view.active'); return v ? v.id : ''; }
  function wanted() { return activeViewId() === 'view-active' && !!cur(); }

  var raf = 0;
  function sync() {
    raf = 0;
    var on = wanted(), bar = byId('v262-ctl');
    if (!bar) return;
    bar.hidden = !on;
    root.classList.toggle('v262-ctl-on', on);
    if (doc.body) doc.body.classList.toggle('v262-ctl-body', on);
    measure();
    if (on) { var g = cur(); bar.setAttribute('data-game', g.type || ''); }
    else if (!byId('v262-del-modal').hidden) closeDelete();
  }
  // the dock sits directly above the bottom nav, whatever height/offset the game's themed nav has
  function measure() {
    var nav = doc.querySelector('.bottom-nav'); if (!nav) return;
    var cs = global.getComputedStyle(nav); if (cs.display === 'none') return;
    var r = nav.getBoundingClientRect(); if (r.height < 1) return;
    var off = Math.max(0, Math.round(root.clientHeight - r.top));
    if (root.__v262off !== off) { root.__v262off = off; root.style.setProperty('--v262-nav-off', off + 'px'); }
  }
  function schedule() { if (!raf) raf = global.requestAnimationFrame ? global.requestAnimationFrame(sync) : global.setTimeout(sync, 16); }

  function leave() { if (typeof global.showView === 'function') global.showView('new'); }
  function log() { if (typeof global.openEndGameModal === 'function') global.openEndGameModal(); }
  function askDelete() {
    var g = cur(), m = byId('v262-del-modal'); if (!g || !m) return false;
    var n = (g.players || []).length, r = Array.isArray(g.rounds) ? g.rounds.length : 0;
    var bits = [gameName(g), n + (n === 1 ? ' player' : ' players')];
    if (r) bits.push(r + (r === 1 ? ' round' : ' rounds'));
    byId('v262-del-title').textContent = 'Delete ' + gameName(g) + '?';
    byId('v262-del-sub').textContent = bits.join(' \u00b7 ') + '. It will be discarded and will not be saved to History.';
    m.setAttribute('data-game', g.type || '');
    m.hidden = false; root.classList.add('v262-sheet-open'); doc.body.classList.add('v262-sheet-lock');
    var c = byId('v262-del-cancel'); if (c && c.focus) { try { c.focus({ preventScroll: true }); } catch (_) {} }
    return true;
  }
  function closeDelete() { var m = byId('v262-del-modal'); if (m) m.hidden = true; root.classList.remove('v262-sheet-open'); if (doc.body) doc.body.classList.remove('v262-sheet-lock'); }
  function confirmDelete() { closeDelete(); return typeof global.discardGame === 'function' ? global.discardGame() : false; }
  doc.addEventListener('keydown', function (e) { var m = byId('v262-del-modal'); if (e.key === 'Escape' && m && !m.hidden) closeDelete(); });

  // ---- safe-area: the top inset is never guessed (v26.2). black-translucent is on (v26.2.1), so the page runs under the status bar and env() reports
  // the real inset (62 on a Pro iPhone); v262_controls.css lifts content to the ~112px blur line from it. The old 50px top fallback padding stays gone
  // (it double-padded whenever the inset read 0). The bottom keeps its (zero) fallback variable for the home indicator. ----
  function safeAreaFallback() {
    root.style.setProperty('--tt-sab-fb', '0px');
    root.classList.remove('v262-sat-fallback');
  }

  // Flip 7: the target sheet no longer offers Discard Game (the dock's Delete covers it). The sheet's markup is rendered by engine.js,
  // which UI work must not edit, so the button is removed from the DOM as soon as the sheet renders (MutationObserver callbacks run
  // before paint, so it never shows). Only the button goes; discardGame() and the sheet's other controls are untouched.
  function stripF7Discard() { var d = byId('f7-opt-discard'); if (d && d.parentNode) d.parentNode.removeChild(d); }
  // Qwirkle: engine.js writes 'Pass / Swap Tiles' or 'Add Turn' into #qw-btn-add and nothing else, so the theme reads the label to style the two
  // states differently (outline = pass, filled = add). Style only; the click handler and the label are the engine's.
  function qwCtaMode() { var b = byId('qw-btn-add'); if (!b) return; var m = /^\s*Pass/i.test(b.textContent) ? 'pass' : 'add'; if (b.getAttribute('data-mode') !== m) b.setAttribute('data-mode', m); }
  // Carcassonne: the Undo pill follows the engine's own API (window.carcCanUndo / window.carcUndo). If the engine does not expose both, the pill and its row stay hidden.
  // carcCanUndo() is re-read after every click, typed digit, change/blur, redraw of the tally and game open, so the enabled state tracks every score change and every undo.
  var ccT = 0;
  function ccUndoSync() {
    var b = byId('cc-undo'), row = byId('cc-top'); if (!b) return;
    var has = typeof global.carcCanUndo === 'function' && typeof global.carcUndo === 'function', can = false;
    if (has) { try { can = global.carcCanUndo() === true; } catch (e) { can = false; } }
    if (row) row.hidden = !has; b.hidden = !has; b.disabled = !can;
  }
  function ccSched() { if (ccT) return; ccT = setTimeout(function () { ccT = 0; ccUndoSync(); }, 0); }
  function init() {
    if (byId('cc-undo')) {
      ['click', 'input', 'change', 'focusout', 'keyup'].forEach(function (t) { doc.addEventListener(t, ccSched, true); });
      var cl = byId('cc-list'); if (cl) new MutationObserver(ccSched).observe(cl, { childList: true, subtree: true, characterData: true });
      new MutationObserver(ccSched).observe(doc.body, { attributes: true, attributeFilter: ['class'] });
      global.addEventListener('pageshow', ccSched); ccUndoSync();
    }
    var qwa = byId('qw-btn-add'); if (qwa) { new MutationObserver(qwCtaMode).observe(qwa, { childList: true, characterData: true, subtree: true }); qwCtaMode(); }
    var shell = byId('app-shell'); if (!shell || !byId('v262-ctl')) return;
    var f7s = byId('f7-sheet'); if (f7s) { new MutationObserver(stripF7Discard).observe(f7s, { childList: true, subtree: true }); stripF7Discard(); }
    var mo = new MutationObserver(schedule);
    mo.observe(shell, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    mo.observe(doc.body, { attributes: true, attributeFilter: ['class'] });
    doc.addEventListener('click', schedule, true);
    global.addEventListener('pageshow', schedule);
    global.addEventListener('resize', schedule);
    if (global.ResizeObserver) { var nav = doc.querySelector('.bottom-nav'); if (nav) new ResizeObserver(schedule).observe(nav); }
    doc.addEventListener('transitionend', schedule, true);
    safeAreaFallback();
    global.addEventListener('resize', safeAreaFallback); global.addEventListener('orientationchange', safeAreaFallback);
    sync();
  }
  global.TallyItV262 = { leave: leave, log: log, askDelete: askDelete, closeDelete: closeDelete, confirmDelete: confirmDelete, sync: sync, measure: measure, stripF7Discard: stripF7Discard, qwCtaMode: qwCtaMode, ccUndoSync: ccUndoSync, safeAreaFallback: safeAreaFallback };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(window);
