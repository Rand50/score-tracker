/**
 * TallyIt — Account deletion + data export (window.TallyItAccount).
 * Requires supabase_v28_account_deletion.sql and the delete-account Edge Function
 * (supabase/functions/delete-account). Uses window.sb (Supabase v2 client).
 * NEVER throws. Every async call resolves to an object with `ok`:
 *   { ok:true, ... }
 *   { ok:false, unavailable:true, error }   SQL or Edge Function not deployed yet (re-probed every 30s)
 *   { ok:false, error:'not_signed_in'|'invalid_confirmation'|'forbidden'|'reauth_required'|
 *                    'prepare_failed'|'delete_failed'|'network'|..., message }
 *
 *   canDeleteAccount()          -> {ok, allowed, reason?:'admin'|'not_signed_in'}  (admin = public.is_admin())
 *   exportMyData()              -> {ok, data}       data = export_my_data() JSON (format 'tallyit-export-v1')
 *   downloadMyData()            -> {ok, filename}   saves tallyit-export-YYYY-MM-DD.json in the browser
 *   deleteAccount({confirm})    -> {ok:true, cleared:n}   confirm must be exactly 'DELETE'.
 *        On success the auth user is gone: the adapter signs out (ScoreAuth.signOut, or a local
 *        sb.auth.signOut) and clears local caches, then fires 'tallyit:account-deleted'.
 *        On {error:'reauth_required'} send the person through Google / magic link and call again.
 *        On {error:'delete_failed', prepared:true} the data is already removed; keep the session
 *        and call deleteAccount again (prepare is idempotent; retry finishes auth.admin.deleteUser).
 *        Do not sign out on this error — a new sign-in would be required. The Edge Function also
 *        revokes refresh sessions after prepare, so other devices cannot stay signed in.
 *   clearLocalData({includeDevicePrefs}) -> number of keys removed (gst_*, active sessions, Spoons,
 *        Supabase auth token; house rules kept unless includeDevicePrefs)
 *   isMigrationReady()          -> true | false | null (unknown yet)
 */
(function (global) {
  'use strict';

  const MIGRATION_RETRY_MS = 30 * 1000;
  const FUNCTION_NAME = 'delete-account';
  const LOCAL_EXACT = ['tallyit_active_sessions_v1', 'tallyit_focused_session_id_v1', 'tallyit_spoons_active'];
  const DEVICE_PREFS = ['tallyit_house_rules_v1'];
  const AUTH_TOKEN_RE = /^sb-.+-auth-token(-code-verifier)?$/;

  let migrationReady = null;
  let migrationCheckedAt = 0;

  function getClient() { return global.sb || null; }

  async function getAuthUser() {
    let user = null;
    if (global.ScoreAuth && typeof global.ScoreAuth.getUser === 'function') {
      try { const u = await global.ScoreAuth.getUser(); if (u && u.id) user = u; } catch (_) {}
    }
    if (!user) {
      const client = getClient();
      if (client && client.auth && typeof client.auth.getSession === 'function') {
        try {
          const { data: { session } } = await client.auth.getSession();
          if (session && session.user) user = session.user;
        } catch (_) {}
      }
    }
    return user;
  }

  function isMissingMigrationError(err) {
    if (!err) return false;
    const code = String(err.code || '').toUpperCase();
    const msg = String(err.message || err.details || err.hint || '').toLowerCase();
    if (code === '42P01' || code === '42883' || code === '42703' || code === 'PGRST202' || code === 'PGRST205') return true;
    return msg.includes('does not exist') || msg.includes('could not find the table') || msg.includes('could not find the function');
  }
  function markMissing() { migrationReady = false; migrationCheckedAt = Date.now(); }
  function shouldSkip(client) {
    if (!client) return true;
    if (migrationReady !== false) return false;
    if (Date.now() - migrationCheckedAt > MIGRATION_RETRY_MS) { migrationReady = null; return false; }
    return true;
  }
  const UNAVAILABLE = 'Account deletion is not available yet. Try again in a bit.';
  const unavailable = () => ({ ok: false, unavailable: true, error: UNAVAILABLE });
  const notSignedIn = () => ({ ok: false, error: 'not_signed_in', message: 'Sign in first.' });

  function emit(name, detail) {
    try {
      if (typeof global.dispatchEvent === 'function' && typeof global.CustomEvent === 'function') {
        global.dispatchEvent(new global.CustomEvent(name, { detail }));
      }
    } catch (_) {}
  }

  async function callRpc(name, args) {
    try {
      const client = getClient();
      if (shouldSkip(client)) return unavailable();
      let res;
      try { res = await client.rpc(name, args || {}); }
      catch (e) { return { ok: false, error: 'network', message: (e && e.message) || 'Network error. Try again.' }; }
      const { data, error } = res || {};
      if (error) {
        if (isMissingMigrationError(error)) { markMissing(); return unavailable(); }
        return { ok: false, code: error.code || null, error: 'rpc_error', message: error.message || 'Something went wrong.' };
      }
      migrationReady = true;
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: 'unknown', message: (e && e.message) || 'Something went wrong.' };
    }
  }

  // ------------------------------------------------------------------ local data
  function keysOf(store) {
    const out = [];
    try {
      if (!store) return out;
      if (typeof store.length === 'number' && typeof store.key === 'function') {
        for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k != null) out.push(k); }
      } else {
        Object.keys(store).forEach((k) => out.push(k));
      }
    } catch (_) {}
    return out;
  }
  function clearLocalData(opts) {
    let n = 0;
    const extra = opts && opts.includeDevicePrefs ? DEVICE_PREFS : [];
    const wipe = (store, all) => {
      keysOf(store).forEach((k) => {
        const hit = k.indexOf('gst_') === 0 || (all && (LOCAL_EXACT.includes(k) || extra.includes(k) || AUTH_TOKEN_RE.test(k)));
        if (!hit) return;
        try { store.removeItem(k); n++; } catch (_) {}
      });
    };
    try { wipe(global.localStorage, true); } catch (_) {}
    try { wipe(global.sessionStorage, true); } catch (_) {}
    return n;
  }

  // ------------------------------------------------------------------ public API
  async function canDeleteAccount() {
    try {
      const user = await getAuthUser();
      if (!user) return { ok: true, allowed: false, reason: 'not_signed_in' };
      const client = getClient();
      if (!client) return { ok: false, error: 'network', message: 'Not connected.' };
      let res;
      try { res = await client.rpc('is_admin'); } catch (e) { return { ok: false, error: 'network', message: (e && e.message) || 'Network error.' }; }
      if (res && res.error) return { ok: false, error: 'rpc_error', message: res.error.message || 'Could not check the account.' };
      if (res && res.data === true) return { ok: true, allowed: false, reason: 'admin' };
      return { ok: true, allowed: true };
    } catch (e) {
      return { ok: false, error: 'unknown', message: (e && e.message) || 'Something went wrong.' };
    }
  }

  async function exportMyData() {
    try {
      const user = await getAuthUser();
      if (!user) return notSignedIn();
      const r = await callRpc('export_my_data');
      if (!r.ok) return r;
      const d = r.data;
      if (!d || typeof d !== 'object' || typeof d.ok !== 'boolean') return { ok: false, error: 'unexpected', message: 'Unexpected reply.' };
      if (!d.ok) return { ok: false, error: d.error || 'export_failed', message: d.message || 'Could not export your data.' };
      return { ok: true, data: d };
    } catch (e) {
      return { ok: false, error: 'unknown', message: (e && e.message) || 'Something went wrong.' };
    }
  }

  function exportFilename(d) {
    const dt = d instanceof Date && !isNaN(d) ? d : new Date();
    const p = (x) => String(x).padStart(2, '0');
    return 'tallyit-export-' + dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate()) + '.json';
  }

  async function downloadMyData() {
    try {
      const r = await exportMyData();
      if (!r.ok) return r;
      const filename = exportFilename(new Date());
      const text = JSON.stringify(r.data, null, 2);
      const doc = global.document;
      if (!doc || typeof global.Blob !== 'function' || !global.URL || typeof global.URL.createObjectURL !== 'function') {
        return { ok: false, error: 'download_unsupported', message: 'This browser cannot save files.', data: r.data };
      }
      const url = global.URL.createObjectURL(new global.Blob([text], { type: 'application/json' }));
      const a = doc.createElement('a');
      a.href = url; a.download = filename; a.rel = 'noopener';
      (doc.body || doc.documentElement).appendChild(a);
      a.click();
      setTimeout(() => { try { a.remove(); global.URL.revokeObjectURL(url); } catch (_) {} }, 1000);
      return { ok: true, filename, bytes: text.length };
    } catch (e) {
      return { ok: false, error: 'unknown', message: (e && e.message) || 'Could not save the file.' };
    }
  }

  async function readFnError(error) {
    // supabase-js FunctionsHttpError keeps the Response in error.context
    let status = null; let body = null;
    try {
      const ctx = error && error.context;
      if (ctx) {
        status = typeof ctx.status === 'number' ? ctx.status : null;
        if (typeof ctx.clone === 'function') { try { body = await ctx.clone().json(); } catch (_) { body = null; } }
        else if (typeof ctx.json === 'function') { try { body = await ctx.json(); } catch (_) { body = null; } }
      }
    } catch (_) {}
    return { status, body };
  }

  async function signOutAfterDelete() {
    try {
      if (global.ScoreAuth && typeof global.ScoreAuth.signOut === 'function') { await global.ScoreAuth.signOut(); return true; }
    } catch (_) {}
    try {
      const client = getClient();
      if (client && client.auth && typeof client.auth.signOut === 'function') { await client.auth.signOut({ scope: 'local' }); return true; }
    } catch (_) {}
    return false;
  }

  async function deleteAccount(opts) {
    try {
      const confirm = opts && typeof opts === 'object' ? opts.confirm : opts;
      if (confirm !== 'DELETE') return { ok: false, error: 'invalid_confirmation', message: 'Type DELETE to confirm.' };
      const user = await getAuthUser();
      if (!user) return notSignedIn();
      const client = getClient();
      if (shouldSkip(client)) return client ? unavailable() : { ok: false, error: 'network', message: 'Not connected.' };
      if (!client.functions || typeof client.functions.invoke !== 'function') return unavailable();

      let res;
      try { res = await client.functions.invoke(FUNCTION_NAME, { body: { confirm: 'DELETE' } }); }
      catch (e) { return { ok: false, error: 'network', message: (e && e.message) || 'Network error. Try again.' }; }
      let data = res && res.data; const error = res && res.error;
      if (typeof data === 'string') { try { data = JSON.parse(data); } catch (_) { data = null; } }

      if (error) {
        const { status, body } = await readFnError(error);
        if (status === 404) { markMissing(); return unavailable(); }  // our function never returns 404: not deployed
        if (body && typeof body === 'object' && body.error) {
          const out = { ok: false, error: body.error, message: body.message || 'Could not delete the account.' };
          if (body.prepared) out.prepared = true;
          if (status) out.status = status;
          return out;
        }
        const name = String((error && error.name) || '');
        if (/Fetch|Relay/.test(name) || status == null) return { ok: false, error: 'network', message: 'Could not reach the server. Nothing was deleted.' };
        return { ok: false, error: 'server_error', status, message: (error && error.message) || 'Could not delete the account.' };
      }
      if (!data || data.ok !== true) {
        return { ok: false, error: (data && data.error) || 'unexpected', message: (data && data.message) || 'Unexpected reply.' };
      }

      migrationReady = true;
      const signedOut = await signOutAfterDelete();
      const cleared = clearLocalData();
      emit('tallyit:account-deleted', { user_id: user.id });
      return { ok: true, signedOut, cleared };
    } catch (e) {
      return { ok: false, error: 'unknown', message: (e && e.message) || 'Something went wrong.' };
    }
  }

  global.TallyItAccount = {
    canDeleteAccount,
    exportMyData,
    downloadMyData,
    deleteAccount,
    clearLocalData,
    exportFilename,
    isMigrationReady: () => migrationReady,
    FUNCTION_NAME,
  };
})(typeof window !== 'undefined' ? window : globalThis);
