/* TallyIt v28 sweep fixes, UI layer (window.TallyItV28). Rand's picks 2026-11-30 9:35 PM ET (review-full-sweep/DECISIONS_2026-11-30.md).
   - Dock: Undo | Leave | Log | Delete on every game (UI-007 B). Undo goes through TallyItV28Hooks only (v28_hooks.js).
   - Any open sheet hides the dock and the bottom nav at every size (UI-001 A): html.tt-sheet-open + inert.
   - Log sheet A (UI-009): title "Log <Game> to History?", two buttons (markup in v21_flow_markup.html).
   - Themed in-app sheets replace native alert / confirm / prompt (QA-009). confirm/prompt raised by a tap are answered "cancel"
     on the first pass (exactly what a user pressing Cancel would do, so no state changes); the themed sheet then asks, and on OK
     the same tap is replayed with that answer.
   - Escape closes the topmost sheet first (Link players over History detail, Create Group). Browser Back closes Link players (QA-023, QA-010).
   - Friends B (UI-004): Save only after an edit, Copy as an icon, Refresh removed.
   - Setup: single-option version picker hidden (QA-021), one header row (UI-014). Custom: no app header, theme-custom (UI-013, QA-011).
   - Text glyphs used as icons inside controls become 1.75px-stroke SVGs (UI-011).
   UI only: no scoring math, no engine.js edits; every engine function is called through its existing global. */
(function (global) {
  'use strict';
  var doc = document, root = doc.documentElement;
  function byId(id) { return doc.getElementById(id); }
  function st() { try { return global.ScoreTracker && global.ScoreTracker.getState ? global.ScoreTracker.getState() : null; } catch (_) { return null; } }
  function cur() { var s = st(); return s && s.currentGame ? s.currentGame : null; }
  function activeView() { var v = doc.querySelector('#app-shell .view.active'); return v ? v.id : ''; }
  function gameName(g) {
    var games = (global.ScoreTracker && global.ScoreTracker.GAMES) || [];
    for (var i = 0; i < games.length; i++) if (games[i].id === g.type) return games[i].name;
    return g && g.type === 'other' ? 'Custom game' : 'Game';
  }
  function vis(el) {
    if (!el || !el.isConnected || el.hidden) return false;
    if (el.checkVisibility && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var r = el.getBoundingClientRect(); return r.width > 40 && r.height > 40;
  }
  var ICON = {
    undo: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
    redo: '<path d="M21 12a9 9 0 1 1-9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
    plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
    x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
    check: '<polyline points="20 6 9 17 4 12"/>',
    sort: '<polyline points="7 4 7 20"/><polyline points="3 8 7 4 11 8"/><polyline points="17 20 17 4"/><polyline points="13 16 17 20 21 16"/>',
    down: '<polyline points="6 9 12 15 18 9"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'
  };
  function svg(name, cls) { return '<svg class="' + (cls || 'tt-gi') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>'; }

  // ---------------- dock Undo (4th slot) ----------------
  var H = function () { return global.TallyItV28Hooks || null; };
  function gameKey() { var g = cur(); return g && activeView() === 'view-active' ? String(g.type || '') : ''; }
  function syncUndo() {
    var b = byId('v262-undo'); if (!b) return;
    var h = H(), key = gameKey(), has = !!(h && h.hasUndo());
    root.classList.toggle('tt-dock-undo', has);
    b.disabled = !(has && key && h.canUndo(key));
    b.setAttribute('aria-disabled', String(b.disabled));
  }
  function dockUndo() { var h = H(), key = gameKey(); if (!h || !key) return false; var ok = h.undo(key); syncUndo(); return ok; }

  // ---------------- sheets hide the dock and nav (UI-001 A) ----------------
  // gate 3: the Admin drill-down (.v25-admin-panel, list and row detail) counts as a sheet too; the Admin stats page itself is a view and keeps the nav.
  var SHEETS = '[role="dialog"][aria-modal="true"], #f7-sheet, #v27-cb-sheet, #v26-hist-sheet, .v27-hl-sheet, #tt-dlg';
  function sheetOpen() { var l = doc.querySelectorAll(SHEETS); for (var i = 0; i < l.length; i++) { if (vis(l[i])) return true; } return false; }
  function syncSheets() {
    var on = sheetOpen();
    if (root.classList.contains('tt-sheet-open') !== on) root.classList.toggle('tt-sheet-open', on);
    var nav = doc.querySelector('.bottom-nav'), dock = byId('v262-ctl');
    [nav, dock].forEach(function (el) { if (!el) return; if (on) el.setAttribute('inert', ''); else el.removeAttribute('inert'); });
  }

  // ---------------- Custom game chrome (UI-013 / QA-011) ----------------
  function syncCustom() {
    var g = cur(), on = activeView() === 'view-active' && !!g && (g.type === 'other' || !g.type);
    if (doc.body) doc.body.classList.toggle('theme-custom', on);
    root.classList.toggle('tt-custom-score', on);
    if (on) {
      var t = byId('gen-title'), sb = byId('gen-sub');
      if (t && t.textContent === 'Custom') t.textContent = 'Custom game';
      if (sb && /^Custom rules \u00b7 /.test(sb.textContent)) sb.textContent = sb.textContent.replace(/^Custom rules \u00b7 /, '');
    }
    // UI-016: the Catan banner names the game, not the product
    var ct = byId('catan-title'); if (ct && ct.textContent === 'Score Tracker') ct.textContent = 'Catan';
  }

  // ---------------- Setup (QA-021, UI-014) ----------------
  function syncSetup() {
    var sel = byId('version-select');
    if (sel) {
      var one = sel.options.length <= 1, lab = doc.querySelector('label[for="version-select"]');
      sel.classList.toggle('tt-single', one); if (lab) lab.classList.toggle('tt-single', one);
      sel.setAttribute('aria-hidden', String(one)); if (one) sel.tabIndex = -1; else sel.removeAttribute('tabindex');
    }
    // UI-018 A: the Ready bar is exactly as wide as the setup card at every size (phone card 365 vs bar 378 before gate 2)
    var cta = byId('v21-sticky-cta'), card = byId('setup-screen');
    if (cta && card) { var cw = card.getBoundingClientRect().width, want = cw > 0 ? Math.round(cw) + 'px' : ''; if (cta.style.getPropertyValue('--tt-cta-w') !== want) { if (want) cta.style.setProperty('--tt-cta-w', want); else cta.style.removeProperty('--tt-cta-w'); } }
    // UI-013: Custom setup names "Custom" once in the title; the bar meta drops its "\u00b7 Custom rules" echo
    var meta = byId('v21-cta-meta'); if (meta && /\s\u00b7 Custom rules$/.test(meta.textContent)) meta.textContent = meta.textContent.replace(/\s\u00b7 Custom rules$/, '');
    var art = byId('v23-hero-art'), head = doc.querySelector('#v21-setup-header .v21-setup-head');
    if (art && head && art.parentNode !== head) { art.classList.add('tt-head-art'); head.insertBefore(art, head.firstChild); }
  }

  // ---------------- Log sheet A title ----------------
  function wrapLogSheet() {
    var o = global.openEndGameModal; if (typeof o !== 'function' || o.__v28) return;
    var w = function () { var r = o.apply(this, arguments); var g = cur(), t = byId('v21-end-game-title'); if (g && t) t.textContent = 'Log ' + gameName(g) + ' to History?'; return r; };
    w.__v28 = true; global.openEndGameModal = w;
  }

  // ---------------- themed dialogs (QA-009) ----------------
  var dlg = null, dlgQ = [], replay = null;
  function dlgEl() {
    if (dlg) return dlg;
    dlg = doc.createElement('div'); dlg.id = 'tt-dlg'; dlg.className = 'tt-dlg'; dlg.hidden = true;
    dlg.setAttribute('role', 'dialog'); dlg.setAttribute('aria-modal', 'true'); dlg.setAttribute('aria-labelledby', 'tt-dlg-msg');
    dlg.innerHTML = '<div class="tt-dlg-scrim" data-act="cancel"></div><form class="tt-dlg-card" novalidate>'
      + '<p id="tt-dlg-msg" class="tt-dlg-msg"></p><input id="tt-dlg-input" class="tt-dlg-input" type="text" autocomplete="off" maxlength="40" hidden>'
      + '<div class="tt-dlg-actions"><button type="button" id="tt-dlg-cancel" class="tt-dlg-btn" data-act="cancel">Cancel</button>'
      + '<button type="submit" id="tt-dlg-ok" class="tt-dlg-btn tt-dlg-primary">OK</button></div></form>';
    doc.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) { var a = e.target.closest('[data-act="cancel"]'); if (a) { e.preventDefault(); answer(false); } });
    dlg.querySelector('form').addEventListener('submit', function (e) { e.preventDefault(); answer(true); });
    return dlg;
  }
  function okLabel(kind, msg) {
    if (kind === 'alert') return 'OK';
    if (kind === 'prompt') return /player/i.test(msg) ? 'Add player' : 'Save';
    var m = /^(Reset|Remove|Delete|Switch|Clear|Revoke|Link|Cancel your)/i.exec(msg || '');
    if (!m) return 'Continue';
    return { reset: 'Reset', remove: 'Remove', delete: 'Delete', 'switch': 'Switch', clear: 'Clear', revoke: 'Revoke', link: 'Link', 'cancel your': 'Cancel request' }[m[1].toLowerCase()] || 'Continue';
  }
  function showDlg(o) {
    var d = dlgEl(); dlg.__o = o;
    d.setAttribute('data-kind', o.kind);
    d.querySelector('#tt-dlg-msg').textContent = o.msg;
    var inp = d.querySelector('#tt-dlg-input'); inp.hidden = o.kind !== 'prompt'; inp.value = o.kind === 'prompt' ? (o.def == null ? '' : String(o.def)) : '';
    inp.setAttribute('aria-label', o.msg);
    inp.inputMode = /tiles|number|score/i.test(o.msg) ? 'numeric' : 'text';
    d.querySelector('#tt-dlg-cancel').hidden = o.kind === 'alert';
    d.querySelector('#tt-dlg-ok').textContent = okLabel(o.kind, o.msg);
    d.querySelector('#tt-dlg-ok').classList.toggle('tt-dlg-danger', o.kind === 'confirm' && /^(Remove|Delete|Revoke)/i.test(o.msg));
    d.hidden = false; root.classList.add('tt-dlg-open');
    setTimeout(function () { try { (o.kind === 'prompt' ? inp : d.querySelector('#tt-dlg-ok')).focus({ preventScroll: true }); if (o.kind === 'prompt') inp.select(); } catch (_) {} }, 30);
    schedule();
  }
  function answer(ok) {
    var d = dlg; if (!d || d.hidden) return; var o = d.__o; d.hidden = true; root.classList.remove('tt-dlg-open'); d.__o = null;
    var val = o.kind === 'prompt' ? d.querySelector('#tt-dlg-input').value : null;
    if (ok && o.onOk) o.onOk(val);
    if (dlgQ.length) showDlg(dlgQ.shift()); else schedule();
  }
  function enqueue(o) { if (dlg && !dlg.hidden) dlgQ.push(o); else showDlg(o); }
  var nativeConfirm = global.confirm, nativePrompt = global.prompt;
  var tapCtx = null; // set while a trusted or scripted click is being dispatched
  global.alert = function (msg) { enqueue({ kind: 'alert', msg: String(msg == null ? '' : msg) }); };
  global.confirm = function (msg) {
    if (replay && replay.kind === 'confirm') { var r = replay.value; replay = null; return r; }
    if (tapCtx) { tapCtx.ask = { kind: 'confirm', msg: String(msg == null ? '' : msg) }; return false; }
    return nativeConfirm.call(global, msg);
  };
  global.prompt = function (msg, def) {
    if (replay && replay.kind === 'prompt') { var r = replay.value; replay = null; return r; }
    if (tapCtx) { tapCtx.ask = { kind: 'prompt', msg: String(msg == null ? '' : msg), def: def }; return null; }
    return nativePrompt.call(global, msg, def);
  };
  // A re-render after the cancelled first pass can replace the tapped control, so remember how to find its twin.
  function describe(t) {
    if (!t || t.nodeType !== 1) return null;
    var host = t.parentElement; while (host && !host.id) host = host.parentElement;
    return { id: t.id || '', host: host ? host.id : '', tag: t.tagName, cls: typeof t.className === 'string' ? t.className : '', act: t.getAttribute('data-act') || '', on: t.getAttribute('onclick') || '', text: (t.textContent || '').trim() };
  }
  function refind(t, d) {
    if (t && t.isConnected) return t;
    if (!d) return null;
    if (d.id) return byId(d.id);
    var root = d.host ? byId(d.host) : doc; if (!root) return null;
    var list = root.querySelectorAll(d.tag), best = null;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if ((e.className || '') !== d.cls || (e.getAttribute('data-act') || '') !== d.act || (e.getAttribute('onclick') || '') !== d.on) continue;
      if ((e.textContent || '').trim() === d.text) return e;
      if (!best) best = e;
    }
    return best;
  }
  function onTapStart(e) { if (tapCtx || replay) return; if (e.target && e.target.closest && e.target.closest('#tt-dlg')) return; var tg = e.target && e.target.closest ? (e.target.closest('button, a, input, select, label, [role="button"], [onclick]') || e.target) : e.target; tapCtx = { target: tg, desc: describe(tg), ask: null }; setTimeout(onTapEnd, 0); }
  function onTapEnd() {
    var c = tapCtx; tapCtx = null; if (!c || !c.ask) return;
    var t0 = c.target, d = c.desc, a = c.ask;
    enqueue({ kind: a.kind, msg: a.msg, def: a.def, onOk: function (val) {
      var t = refind(t0, d); if (!t) return;
      replay = { kind: a.kind, value: a.kind === 'confirm' ? true : val };
      try { if (typeof t.click === 'function') t.click(); else t.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } finally { replay = null; }
    } });
  }

  // ---------------- Escape order + Back (QA-023, QA-010) ----------------
  function linkOpen() { var l = byId('v24-link-sheet'); return !!(l && !l.hidden); }
  function closeLink() { if (global.V24Link && global.V24Link.closeLinkSheet) global.V24Link.closeLinkSheet(); else { var l = byId('v24-link-sheet'); if (l) l.hidden = true; } }
  function onKey(e) {
    if (e.key !== 'Escape') return;
    var stop = function () { e.preventDefault(); e.stopImmediatePropagation(); };
    if (dlg && !dlg.hidden) { stop(); answer(false); return; }
    if (linkOpen()) { stop(); closeLink(); return; }
    var cl = byId('v24-claim-sheet'); if (cl && !cl.hidden && global.V24Link && global.V24Link.closeClaimSheet) { stop(); global.V24Link.closeClaimSheet(); return; }
    var cg = byId('soc-create-group-modal'); if (cg && !cg.hidden && global.SocialUI && global.SocialUI.closeCreateGroupModal) { stop(); global.SocialUI.closeCreateGroupModal(); return; }
  }
  var linkState = false;
  function syncLinkHistory() {
    var open = linkOpen();
    if (open && !linkState) { linkState = true; try { global.history.pushState({ ttSheet: 'link' }, ''); } catch (_) {} }
    else if (!open && linkState) { linkState = false; try { if (global.history.state && global.history.state.ttSheet === 'link') global.history.back(); } catch (_) {} }
    // the History detail closed under the sheet: the sheet goes with it
    var det = byId('v26-hist-sheet'); if (open && det && det.hidden) closeLink();
  }
  function onPop() { if (linkOpen()) { linkState = false; closeLink(); } }

  // ---------------- Friends B (UI-004) ----------------
  var nameBase = null;
  function nameRow() { var i = byId('soc-display-name'); return i ? i.closest('.soc-profile-name-row') : null; }
  function syncName() {
    var i = byId('soc-display-name'), row = nameRow(); if (!i || !row) return;
    if (nameBase === null || doc.activeElement !== i && !row.classList.contains('tt-dirty')) nameBase = i.value;
    row.classList.toggle('tt-dirty', i.value.trim() !== String(nameBase).trim() && i.value.trim() !== '');
  }
  function bindFriends() {
    var i = byId('soc-display-name'); if (!i || i.__v28) return; i.__v28 = true;
    i.addEventListener('focus', function () { if (!nameRow().classList.contains('tt-dirty')) nameBase = i.value; });
    i.addEventListener('input', syncName);
    i.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); var s = byId('btn-save-display-name'); if (s && nameRow().classList.contains('tt-dirty')) s.click(); } });
    var s = byId('btn-save-display-name');
    if (s) s.addEventListener('click', function () { setTimeout(function () { nameBase = i.value; nameRow().classList.remove('tt-dirty'); }, 0); });
    var c = byId('btn-copy-code'); if (c) { c.setAttribute('aria-label', 'Copy friend code'); c.title = 'Copy friend code'; }
  }
  // Create Group: "+" with an empty name says why nothing happened (QA-010)
  function addGroupGuest() {
    var inp = byId('soc-group-guest-input'), msg = byId('soc-group-modal-msg');
    if (inp && !inp.value.trim()) { if (msg) { msg.textContent = 'Type a guest name first.'; msg.setAttribute('data-tone', 'error'); msg.className = 'soc-status-msg error'; } try { inp.focus(); } catch (_) {} return false; }
    if (msg && /guest name first/.test(msg.textContent)) { msg.textContent = ''; msg.className = 'soc-status-msg'; }
    return typeof global.addGroupModalGuest === 'function' ? global.addGroupModalGuest() : false;
  }

  // ---------------- glyph icons -> SVG (UI-011) ----------------
  var GLYPH = { '\u21c5': 'sort', '\u21bb': 'redo', '\u21ba': 'undo', '\u2715': 'x', '\u00d7': 'x', '\u2713': 'check', '\u25be': 'down' };
  var GLYPH_RE = /[\u21c5\u21bb\u21ba\u2715\u00d7\u2713\u25be]/;
  // A multiplication sign is only an icon when it stands alone ("\u00d72" on the Flip 7 keypad is a value).
  function glyphOf(t) { var m = GLYPH_RE.exec(t); if (!m) return null; if (m[0] === '\u00d7' && t.trim() !== '\u00d7') return null; return m; }
  // every stroked icon inside a control draws at 1.75 (Catan category chevrons were 3, the Hearts moon 1.6). Filled art (meeples, suits) is left alone.
  var STROKE_SKIP = '.cc-meeple, .cc-olive, [class*="suit"], [class*="pip"]';
  function strokes(b) {
    var l = b.querySelectorAll('svg'); for (var i = 0; i < l.length; i++) { var sv = l[i]; if (sv.closest(STROKE_SKIP)) continue;
      var stroked = sv.getAttribute('fill') === 'none' || sv.getAttribute('stroke') === 'currentColor' || sv.querySelector('[stroke="currentColor"]');
      if (!stroked) continue;
      [sv].concat(Array.prototype.slice.call(sv.querySelectorAll('[stroke-width]'))).forEach(function (e) { var w = e.getAttribute('stroke-width'); if (w && w !== '1.75' && (e === sv || +w > 1.05)) e.setAttribute('stroke-width', '1.75'); }); }
  }
  function decorate(rootEl) {
    if (!rootEl || !rootEl.querySelectorAll) return;
    var CTL = 'button, [role="button"], .chip-remove';
    var list = Array.prototype.slice.call(rootEl.querySelectorAll(CTL));
    // a re-render inside a control (Flip 7 sort writes "<span>\u21c5</span>Top Score" into its button) arrives as a child node: decorate its control too
    var up = rootEl.closest ? rootEl.closest(CTL) : null; if (up && list.indexOf(up) < 0) list.push(up);
    for (var i = 0; i < list.length; i++) {
      var b = list[i]; if (b.closest('svg') || b.closest('#tt-dlg') || /(^|[\s-])(key|calc)|calc-|-key\b/.test(b.className || '')) continue;
      var w = doc.createTreeWalker(b, NodeFilter.SHOW_TEXT, null), n, todo = [];
      while ((n = w.nextNode())) { if (n.parentNode && n.parentNode.closest && n.parentNode.closest('.tt-gi-wrap')) continue; var t = n.nodeValue; if (glyphOf(t) || /^\s*\+(\s|$)/.test(t)) todo.push(n); }
      todo.forEach(function (tn) {
        var t = tn.nodeValue, m = glyphOf(t), name, rest;
        if (m) { name = GLYPH[m[0]]; rest = t.replace(m[0], ''); } else { name = 'plus'; rest = t.replace(/^\s*\+/, ''); }
        // The glyph stays in the text as visually hidden copy, so the button's name and textContent do not change.
        var span = doc.createElement('span'); span.className = 'tt-gi-wrap'; span.innerHTML = svg(name) + '<span class="tt-sr">' + (m ? m[0] : '+') + '</span>';
        tn.parentNode.insertBefore(span, tn);
        var at = m ? m.index : t.indexOf('+'), lead = t.slice(0, at), after = t.slice(at + 1);
        if (lead.trim()) span.parentNode.insertBefore(doc.createTextNode(lead), span);
        if (after.length) tn.nodeValue = after; else tn.parentNode.removeChild(tn);
      });
      strokes(b);
    }
  }

  // ---------------- one scheduler ----------------
  var raf = 0;
  function run() { raf = 0; syncSheets(); syncUndo(); syncCustom(); syncSetup(); syncLinkHistory(); bindFriends(); wrapLogSheet(); }
  function schedule() { if (!raf) raf = global.requestAnimationFrame ? global.requestAnimationFrame(run) : global.setTimeout(run, 16); }
  var decoQ = new Set(), decoT = 0;
  function queueDeco(n) { decoQ.add(n); if (!decoT) decoT = setTimeout(function () { decoT = 0; var l = Array.from(decoQ); decoQ.clear(); l.forEach(function (x) { if (x.isConnected) decorate(x.nodeType === 1 ? x : x.parentElement); }); }, 0); }
  function init() {
    wrapLogSheet();
    doc.addEventListener('click', onTapStart, true);
    doc.addEventListener('click', function () { onTapEnd(); }, false);
    global.addEventListener('keydown', onKey, true);
    global.addEventListener('popstate', onPop);
    var h = H(); if (h) h.onUndoChange(function () { syncUndo(); });
    var mo = new MutationObserver(function (recs) {
      schedule();
      for (var i = 0; i < recs.length; i++) { var r = recs[i]; if (r.type === 'childList') { for (var j = 0; j < r.addedNodes.length; j++) { var a = r.addedNodes[j]; if (a.nodeType === 1 && !(a.classList && a.classList.contains('tt-gi-wrap'))) queueDeco(a); else if (a.nodeType === 3 && a.parentElement && (GLYPH_RE.test(a.nodeValue + '') || /^\s*\+(\s|$)/.test(a.nodeValue + ''))) queueDeco(a.parentElement); } } else if (r.type === 'characterData' && r.target.parentElement) queueDeco(r.target.parentElement); }
    });
    mo.observe(doc.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'hidden', 'style', 'open'] });
    doc.addEventListener('click', schedule, true); doc.addEventListener('input', schedule, true);
    global.addEventListener('resize', schedule); global.addEventListener('pageshow', schedule);
    decorate(doc.body);
    run();
  }
  global.TallyItV28 = { dockUndo: dockUndo, syncUndo: syncUndo, sync: run, addGroupGuest: addGroupGuest, decorate: decorate, closeDialog: function (ok) { answer(!!ok); }, sheetOpen: sheetOpen };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init); else init();
})(window);
