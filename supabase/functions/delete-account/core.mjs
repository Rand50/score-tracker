// TallyIt delete-account Edge Function: pure core (no Deno, no network). index.ts wires real deps.
// Node-testable: tests/delete_account_fn.test.js imports this file.
//
// POST  Authorization: Bearer <user access token>   body {"confirm":"DELETE"}
//   200 {ok:true}
//   400 {ok:false, error:'invalid_confirmation'|'bad_request'}
//   401 {ok:false, error:'not_signed_in'}
//   403 {ok:false, error:'forbidden'}          admin account (public.is_admin()) is protected
//   403 {ok:false, error:'reauth_required'}    no sign-in within the last 10 minutes
//   405 {ok:false, error:'method_not_allowed'}
//   500 {ok:false, error:'prepare_failed'|'delete_failed'|'misconfigured', message}
//
// Recent sign-in = max(user.last_sign_in_at, token amr[].timestamp) within RECENT_MS. Token iat is
// NOT used: a background session refresh mints a new iat without the person signing in again.

export const RECENT_MS = 10 * 60 * 1000;

export const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function bearerToken(headerValue) {
  const m = /^Bearer\s+(.+)$/i.exec(String(headerValue || '').trim());
  return m ? m[1].trim() : null;
}

// Decode (not verify) the JWT payload. Only called after auth.getUser(token) has verified it.
export function decodeJwtPayload(token) {
  try {
    const part = String(token).split('.')[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((part.length + 3) % 4);
    const json = typeof atob === 'function'
      ? decodeURIComponent(Array.from(atob(b64), (c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0')).join(''))
      : Buffer.from(b64, 'base64').toString('utf8');
    const obj = JSON.parse(json);
    return obj && typeof obj === 'object' ? obj : null;
  } catch (_) {
    return null;
  }
}

// Latest real sign-in time in ms, or 0.
export function lastSignInMs(user, claims) {
  let best = 0;
  const t = user && user.last_sign_in_at ? Date.parse(user.last_sign_in_at) : NaN;
  if (Number.isFinite(t)) best = t;
  const amr = claims && Array.isArray(claims.amr) ? claims.amr : [];
  for (const e of amr) {
    const ts = e && Number(e.timestamp);
    if (Number.isFinite(ts) && ts > 0 && ts * 1000 > best) best = ts * 1000;
  }
  return best;
}

export function isRecentSignIn(user, claims, nowMs, windowMs = RECENT_MS) {
  const t = lastSignInMs(user, claims);
  return t > 0 && nowMs - t <= windowMs && t - nowMs <= 60 * 1000;
}

function reply(status, body) {
  return { status, body, headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' } };
}

/**
 * deps:
 *   getUser(token)            -> {user, error}     verifies the token (service client auth.getUser(jwt))
 *   isAdmin(token)            -> {admin:boolean, error}   rpc('is_admin') as the user
 *   prepare(token, confirm)   -> {data, error}     rpc('delete_my_account_prepare', {p_confirm}) as the user
 *   deleteUser(userId)        -> {error}           service role auth.admin.deleteUser
 *   now()                     -> ms (optional)
 *   log(...)                  (optional, never given tokens)
 */
export function createHandler(deps) {
  const now = deps.now || (() => Date.now());
  const log = deps.log || (() => {});
  return async function handle(req) {
    try {
      const method = String((req && req.method) || '').toUpperCase();
      if (method === 'OPTIONS') return { status: 204, body: null, headers: { ...CORS_HEADERS } };
      if (method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
      if (deps.misconfigured) return reply(500, { ok: false, error: 'misconfigured', message: 'Server is missing configuration.' });

      const token = bearerToken(req.headers && (req.headers.authorization || req.headers.Authorization));
      if (!token) return reply(401, { ok: false, error: 'not_signed_in', message: 'Sign in first.' });

      let body = req.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (_) { return reply(400, { ok: false, error: 'bad_request', message: 'Body must be JSON.' }); }
      }
      const gu = await deps.getUser(token);
      const user = gu && gu.user;
      if (!user || !user.id || (gu && gu.error)) return reply(401, { ok: false, error: 'not_signed_in', message: 'Sign in first.' });

      if (!body || typeof body !== 'object' || body.confirm !== 'DELETE') {
        return reply(400, { ok: false, error: 'invalid_confirmation', message: 'Type DELETE to confirm.' });
      }

      const adm = await deps.isAdmin(token);
      if (!adm || adm.error) return reply(500, { ok: false, error: 'prepare_failed', message: 'Could not check the account. Try again.' });
      if (adm.admin === true) return reply(403, { ok: false, error: 'forbidden', message: 'The admin account cannot be deleted in the app.' });

      const claims = decodeJwtPayload(token);
      if (!isRecentSignIn(user, claims, now())) {
        return reply(403, { ok: false, error: 'reauth_required', message: 'Sign in again, then retry within 10 minutes.' });
      }

      const pr = await deps.prepare(token, 'DELETE');
      if (!pr || pr.error) {
        log('prepare rpc error', pr && pr.error && (pr.error.code || pr.error.message));
        return reply(500, { ok: false, error: 'prepare_failed', message: 'Could not remove your data. Nothing was deleted. Try again.' });
      }
      const data = pr.data;
      if (!data || data.ok !== true) {
        const err = (data && data.error) || 'prepare_failed';
        const status = err === 'not_signed_in' ? 401 : (err === 'forbidden' || err === 'reauth_required') ? 403 : err === 'invalid_confirmation' ? 400 : 500;
        return reply(status, { ok: false, error: err, message: (data && data.message) || 'Could not remove your data.' });
      }

      const del = await deps.deleteUser(user.id);
      if (!del || del.error) {
        log('deleteUser error', del && del.error && (del.error.status || del.error.message));
        return reply(500, { ok: false, error: 'delete_failed', prepared: true,
          message: 'Your data was removed but the sign-in could not be deleted. Try again.' });
      }
      return reply(200, { ok: true });
    } catch (e) {
      log('unhandled', e && e.message);
      return reply(500, { ok: false, error: 'server_error', message: 'Something went wrong. Try again.' });
    }
  };
}
