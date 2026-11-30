/* TallyIt v29 - account deletion UI (window.TallyItAccountUI). Option A, Rand 2026-11-28.
   Calls window.TallyItAccount (v3/account_deletion.js, Backend) only; never edits its logic.
   - entry points: #ad-entry-profile (Friends profile card) and #ad-entry-menu (header menu, under Sign out)
     hidden until canDeleteAccount() answers; hidden signed out and for reason 'admin'; shown if the check fails
     (the server refuses); disabled with "Not available yet" once any call reports unavailable
   - #ad-modal confirm sheet: Download my data (optional), type DELETE exactly, Cancel | Delete account
   - reauth_required: Google / email link, sessionStorage tallyit_resume_delete = '1'; on return the sheet reopens
     with "Signed in again. Type DELETE to finish." and the person types DELETE again (never auto-submits)
   - success: #ad-bye goodbye view, no game theme classes; the adapter has already signed out and cleared local data
   - keyboard: the sheet is lifted above the on-screen keyboard from window.visualViewport (--ad-kb)
   No emoji; icons are 1.75px-stroke SVG in the markup. */
(function (global) {
  'use strict';
  var doc = global.document; if (!doc) return;
  var RESUME_KEY = 'tallyit_resume_delete';
  var RESUME_AT = 'tallyit_resume_delete_at';
  var RESUME_TTL = 15 * 60 * 1000;
  var THEMES = ['theme-catan', 'theme-flip7', 'theme-carcassonne', 'theme-nertz', 'theme-rummikub', 'theme-seven-wonders', 'theme-hearts', 'theme-ohhell', 'theme-qwirkle', 'theme-spoons'];
  var COPY = {
    forbidden: "This account can't be deleted in the app.",
    failed: "Couldn't delete your account. Nothing was changed. Check your connection and try again.",
    unknown: "Couldn't delete your account. Check your connection and try again.",
    partial: "Your data was removed, but we couldn't finish. Tap Delete account again.",
    unavailable: "Account deletion isn't available yet.",
    reauthLink: 'Sign-in link sent to ',
    dlFail: "Couldn't download your data. Try again."
  };
  var st = { access: 'unknown', unavailable: false, busy: false, dlBusy: false, step: 'confirm', lockErr: false, prevFocus: null, checkSeq: 0 };
  var $ = function (id) { return doc.getElementById(id); };
  var API = function () { return global.TallyItAccount || null; };
  var entries = function () { return [$('ad-entry-profile'), $('ad-entry-menu')].filter(Boolean); };

  function ss(op, k, v) { try { var s = global.sessionStorage; if (!s) return null; if (op === 'get') return s.getItem(k); if (op === 'set') s.setItem(k, v); else s.removeItem(k); } catch (_) {} return null; }
  async function signedInUser() {
    try { if (global.ScoreAuth && typeof global.ScoreAuth.getUser === 'function') { var u = await global.ScoreAuth.getUser(); if (u && u.id) return u; } } catch (_) {}
    return null;
  }

  // ---------------- entry points ----------------
  function paintEntries() {
    var show = st.access === 'allowed' || st.access === 'check_failed';
    entries().forEach(function (b) {
      b.hidden = !show;
      b.disabled = !!st.unavailable;
      var note = b.querySelector('.ad-entry-note'); if (note) note.hidden = !st.unavailable;
      if (st.unavailable) b.setAttribute('aria-label', 'Delete account, not available yet'); else b.removeAttribute('aria-label');
    });
  }
  async function refreshAccess() {
    var A = API(); var seq = ++st.checkSeq;
    if (!A || typeof A.canDeleteAccount !== 'function') { st.access = 'none'; paintEntries(); return st.access; }
    try { if (typeof A.isMigrationReady === 'function' && A.isMigrationReady() === false) st.unavailable = true; } catch (_) {}
    var r = null; try { r = await A.canDeleteAccount(); } catch (_) { r = null; }
    if (seq !== st.checkSeq) return st.access;
    if (r && r.unavailable) { st.unavailable = true; st.access = 'check_failed'; }
    else if (r && r.ok && r.allowed) st.access = 'allowed';
    else if (r && r.ok && r.reason === 'admin') st.access = 'admin';
    else if (r && r.ok && r.reason === 'not_signed_in') st.access = 'signed_out';
    else if (r && r.ok) st.access = 'none';
    else st.access = 'check_failed'; // let the server refuse
    paintEntries();
    return st.access;
  }
  function markUnavailable() { st.unavailable = true; paintEntries(); }

  // ---------------- sheet ----------------
  function setMsg(id, text, tone) { var el = $(id); if (!el) return; el.textContent = text || ''; if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone'); }
  function setErr(text) { var e = $('ad-err'); if (!e) return; e.textContent = text || ''; e.hidden = !text; }
  function syncButtons() {
    var input = $('ad-input'), ok = !!input && input.value === 'DELETE';
    var confirm = $('ad-confirm'), cancel = $('ad-cancel'), dl = $('ad-download');
    if (confirm) {
      confirm.hidden = st.step === 'reauth';
      confirm.disabled = st.busy || !ok || st.unavailable || st.lockErr;
      confirm.textContent = st.busy ? 'Deleting...' : 'Delete account';
      if (st.busy) confirm.setAttribute('aria-busy', 'true'); else confirm.removeAttribute('aria-busy');
    }
    if (cancel) cancel.disabled = st.busy;
    if (dl) dl.disabled = st.busy || st.dlBusy;
    if (input) input.readOnly = st.busy;
  }
  function showStep(step) {
    st.step = step;
    var c = $('ad-confirm-step'), r = $('ad-reauth-step');
    if (c) c.hidden = step !== 'confirm';
    if (r) r.hidden = step !== 'reauth';
    syncButtons();
  }
  function isOpen() { var m = $('ad-modal'); return !!m && !m.hidden; }
  function open(opts) {
    var m = $('ad-modal'); if (!m) return false;
    opts = opts || {};
    try { if (typeof global.closeHeaderMenu === 'function') global.closeHeaderMenu(); } catch (_) {}
    st.prevFocus = opts.returnFocus || doc.activeElement;
    st.busy = false; st.lockErr = false;
    var input = $('ad-input'); if (input) input.value = '';
    setErr(st.unavailable ? COPY.unavailable : ''); setMsg('ad-dl-msg', ''); setMsg('ad-reauth-msg', '');
    var note = $('ad-resume-note'); if (note) note.hidden = !opts.resumed;
    showStep('confirm');
    m.hidden = false;
    doc.documentElement.classList.add('ad-lock');
    bindViewport(true);
    // never autofocus the field: the keyboard would open over the sheet before the person has read it
    var t = $('ad-title'); if (t) { try { t.focus({ preventScroll: true }); } catch (_) { t.focus(); } }
    refreshAccess().then(syncButtons);
    return true;
  }
  function close() {
    var m = $('ad-modal'); if (!m || st.busy) return;
    m.hidden = true;
    doc.documentElement.classList.remove('ad-lock');
    bindViewport(false);
    var pf = st.prevFocus; st.prevFocus = null;
    if (pf && pf.focus && doc.body.contains(pf) && !pf.hidden) { try { pf.focus({ preventScroll: true }); } catch (_) {} }
  }

  async function download() {
    var A = API(); if (!A || st.dlBusy || st.busy) return;
    st.dlBusy = true; syncButtons(); setMsg('ad-dl-msg', 'Preparing your file...');
    var r = null; try { r = await A.downloadMyData(); } catch (_) { r = null; }
    st.dlBusy = false;
    if (r && r.ok) setMsg('ad-dl-msg', 'Saved ' + (r.filename || 'your data'), 'ok');
    else if (r && r.unavailable) { markUnavailable(); setMsg('ad-dl-msg', COPY.unavailable, 'error'); setErr(COPY.unavailable); }
    else setMsg('ad-dl-msg', (r && r.message) || COPY.dlFail, 'error');
    syncButtons();
  }

  async function confirmDelete() {
    var A = API(), input = $('ad-input');
    if (!A || st.busy || !input || input.value !== 'DELETE' || st.unavailable) return;
    st.busy = true; setErr(''); syncButtons();
    var r = null; try { r = await A.deleteAccount({ confirm: 'DELETE' }); } catch (_) { r = null; }
    st.busy = false;
    if (r && r.ok) { showGoodbye(r); return; }
    var e = (r && r.error) || 'unknown';
    if (r && r.unavailable) { markUnavailable(); setErr(COPY.unavailable); }
    else if (e === 'reauth_required') { showStep('reauth'); var g = $('ad-google'); if (g) { try { g.focus({ preventScroll: true }); } catch (_) {} } return; }
    else if (e === 'not_signed_in') { st.access = 'signed_out'; paintEntries(); close(); toLogin(); return; }
    else if (e === 'forbidden') { st.lockErr = true; setErr(COPY.forbidden); }
    else if (e === 'delete_failed' && r.prepared) setErr(COPY.partial);
    else if (e === 'prepare_failed' || e === 'server_error' || e === 'network') setErr(COPY.failed);
    else if (e === 'delete_failed') setErr(COPY.failed);
    else setErr(COPY.unknown);
    syncButtons();
  }

  function toLogin() {
    try { if (global.ScoreAuth && typeof global.ScoreAuth.signOut === 'function') { global.ScoreAuth.signOut(); return; } } catch (_) {}
    var lv = $('login-view'), as = $('app-shell');
    if (as) { as.hidden = true; as.classList.add('auth-hidden'); }
    if (lv) { lv.hidden = false; lv.classList.remove('auth-hidden'); lv.style.display = 'flex'; }
  }

  // ---------------- re-sign-in ----------------
  function setResume() { ss('set', RESUME_KEY, '1'); ss('set', RESUME_AT, String(Date.now())); }
  function clearResume() { ss('del', RESUME_KEY); ss('del', RESUME_AT); }
  var loginMsgObs = null;
  function mirrorLoginMsg() {
    var src = $('login-msg'); if (!src || !global.MutationObserver) return;
    if (loginMsgObs) loginMsgObs.disconnect();
    var copy = function () {
      var t = (src.textContent || '').trim(); if (!t) return;
      var tone = src.getAttribute('data-tone');
      if (tone === 'success' && st.reauthEmail) setMsg('ad-reauth-msg', COPY.reauthLink + st.reauthEmail + '. Open it, then type DELETE to finish.', 'ok');
      else setMsg('ad-reauth-msg', t, tone === 'error' ? 'error' : null);
    };
    loginMsgObs = new MutationObserver(copy); loginMsgObs.observe(src, { childList: true, characterData: true, subtree: true, attributes: true });
  }
  async function reauthGoogle() {
    setResume(); mirrorLoginMsg();
    try { if (global.ScoreAuth && typeof global.ScoreAuth.signInWithGoogle === 'function') await global.ScoreAuth.signInWithGoogle(); else setMsg('ad-reauth-msg', 'Google sign-in is not available right now.', 'error'); }
    catch (_) { setMsg('ad-reauth-msg', 'Google sign-in failed. Try again.', 'error'); }
  }
  async function reauthEmail() {
    var u = await signedInUser(); var email = u && u.email ? String(u.email) : '';
    var field = $('email'), form = $('magic-link-form');
    if (!field || !form) { setMsg('ad-reauth-msg', 'Email sign-in is not available right now.', 'error'); return; }
    setResume(); st.reauthEmail = email; mirrorLoginMsg();
    // prefill the existing magic-link form and submit it, so ScoreAuth.signInWithEmail runs as its own submit handler
    field.value = email;
    try { if (typeof form.requestSubmit === 'function') form.requestSubmit(); else form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })); }
    catch (_) { setMsg('ad-reauth-msg', 'Could not send the sign-in link. Try again.', 'error'); }
  }
  async function checkResume() {
    if (ss('get', RESUME_KEY) !== '1') return false;
    var at = Number(ss('get', RESUME_AT) || 0);
    if (at && Date.now() - at > RESUME_TTL) { clearResume(); return false; }
    for (var i = 0; i < 40; i++) {
      var u = await signedInUser();
      var shell = $('app-shell');
      if (u && shell && !shell.hidden) {
        clearResume();
        await refreshAccess();
        if (st.access === 'admin' || st.access === 'signed_out') return false;
        open({ resumed: true });
        return true;
      }
      await new Promise(function (r) { setTimeout(r, 500); });
      if (ss('get', RESUME_KEY) !== '1') return false;
    }
    return false;
  }

  // ---------------- goodbye ----------------
  function showGoodbye() {
    var m = $('ad-modal'); if (m) m.hidden = true;
    bindViewport(false);
    try { if (typeof global.closeHeaderMenu === 'function') global.closeHeaderMenu(); } catch (_) {}
    THEMES.forEach(function (c) { doc.body.classList.remove(c); });
    var hs = $('v26-hist-sheet'); if (hs) hs.hidden = true;
    st.access = 'signed_out'; paintEntries(); clearResume();
    var bye = $('ad-bye'); if (!bye) { toLogin(); return; }
    bye.hidden = false;
    doc.documentElement.classList.add('ad-lock');
    var h = $('ad-bye-h'); if (h) { try { h.focus({ preventScroll: true }); } catch (_) { h.focus(); } }
  }
  async function leaveGoodbye() {
    var bye = $('ad-bye'); if (bye) bye.hidden = true;
    doc.documentElement.classList.remove('ad-lock');
    var u = await signedInUser();
    var lv = $('login-view');
    if (u || !lv || lv.hidden) toLogin();
    var g = $('btn-google-signin'); if (g) { try { g.focus({ preventScroll: true }); } catch (_) {} }
  }

  // ---------------- keyboard: lift the sheet above it ----------------
  var vvBound = false, forcedKb = null;
  function updateKb() {
    var m = $('ad-modal'); if (!m) return;
    var kb = 0, vv = global.visualViewport;
    if (forcedKb != null) kb = forcedKb;
    else if (vv) kb = Math.max(0, Math.round(global.innerHeight - vv.height - vv.offsetTop));
    if (kb > 0) m.style.setProperty('--ad-kb', kb + 'px'); else m.style.removeProperty('--ad-kb');
    if (kb > 0 && doc.activeElement === $('ad-input')) (global.requestAnimationFrame || setTimeout)(keepVisible);
  }
  // the actions bar is sticky at the bottom of the card; scroll the card so the DELETE field sits fully above it
  function keepVisible() {
    var card = doc.querySelector('#ad-modal .ad-card'), input = $('ad-input'), actions = doc.querySelector('#ad-modal .ad-actions');
    if (!card || !input || !actions || $('ad-confirm-step').hidden) return;
    var gap = input.getBoundingClientRect().bottom + 10 - actions.getBoundingClientRect().top;
    if (gap > 0) card.scrollTop += Math.ceil(gap);
  }
  function reveal() { updateKb(); keepVisible(); }
  function bindViewport(on) {
    var vv = global.visualViewport;
    if (on && !vvBound) { vvBound = true; if (vv) { vv.addEventListener('resize', updateKb); vv.addEventListener('scroll', updateKb); } }
    else if (!on && vvBound) { vvBound = false; if (vv) { vv.removeEventListener('resize', updateKb); vv.removeEventListener('scroll', updateKb); } forcedKb = null; updateKb(); }
    if (on) updateKb();
  }

  // ---------------- wiring ----------------
  function onClick(e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-ad]') : null;
    if (!b || b.disabled) return;
    var a = b.getAttribute('data-ad');
    if (a === 'open') { e.preventDefault(); if (!st.unavailable) open({ returnFocus: b.id === 'ad-entry-menu' ? $('btn-header-menu') : b }); }
    else if (a === 'cancel') close();
    else if (a === 'download') download();
    else if (a === 'confirm') confirmDelete();
    else if (a === 'google') reauthGoogle();
    else if (a === 'email') reauthEmail();
    else if (a === 'bye') leaveGoodbye();
  }
  function onKey(e) {
    if (!isOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); close(); return; }
    if (e.key === 'Enter' && e.target && e.target.id === 'ad-input') { e.preventDefault(); try { e.target.blur(); } catch (_) {} }
    if (e.key === 'Tab') { // keep focus inside the sheet
      var f = [].slice.call(doc.querySelectorAll('#ad-modal button:not([disabled]):not([hidden]), #ad-modal input:not([disabled])')).filter(function (x) { return x.offsetParent !== null; });
      if (!f.length) return;
      var first = f[0], last = f[f.length - 1];
      if (e.shiftKey && doc.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && doc.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  function init() {
    doc.addEventListener('click', onClick);
    doc.addEventListener('keydown', onKey);
    var input = $('ad-input');
    if (input) {
      input.addEventListener('input', function () { if (st.lockErr) { st.lockErr = false; } syncButtons(); });
      input.addEventListener('focus', function () { setTimeout(reveal, 60); setTimeout(reveal, 350); });
    }
    // check when the header menu opens and when Friends (the profile card) opens
    var hb = $('btn-header-menu'); if (hb) hb.addEventListener('click', function () { refreshAccess(); }, true);
    var social = $('view-social');
    if (social && global.MutationObserver) {
      var wasActive = social.classList.contains('active');
      new MutationObserver(function () { var on = social.classList.contains('active'); if (on && !wasActive) refreshAccess(); wasActive = on; }).observe(social, { attributes: true, attributeFilter: ['class'] });
    }
    global.addEventListener('tallyit:account-deleted', function () { if (!$('ad-bye') || $('ad-bye').hidden) showGoodbye(); });
    // signed in / out: the app shell is shown or hidden by the auth script
    var shell = $('app-shell');
    if (shell && global.MutationObserver) {
      var wasShown = !shell.hidden;
      new MutationObserver(function () {
        var shown = !shell.hidden;
        if (shown && !wasShown) { refreshAccess(); checkResume(); }
        if (!shown && wasShown) { st.access = 'signed_out'; paintEntries(); if (isOpen() && !st.busy) close(); }
        wasShown = shown;
      }).observe(shell, { attributes: true, attributeFilter: ['hidden', 'class'] });
      if (wasShown) { refreshAccess(); checkResume(); }
    }
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init, { once: true }); else init();

  global.TallyItAccountUI = {
    open: open, close: close, refresh: refreshAccess, checkResume: checkResume, showGoodbye: showGoodbye,
    isOpen: isOpen,
    // test seam: pretend an on-screen keyboard of h CSS px is open (null = read window.visualViewport again)
    _kb: function (h) { forcedKb = h == null ? null : Number(h); updateKb(); if (forcedKb) reveal(); },
    _state: function () { return { access: st.access, unavailable: st.unavailable, busy: st.busy, step: st.step }; }
  };
})(typeof window !== 'undefined' ? window : globalThis);
