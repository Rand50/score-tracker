// TallyIt delete-account Edge Function (Supabase, Deno).
// Deploy (Release & QA only):  supabase functions deploy delete-account --project-ref lezfdnqqfejqyxqwlcfg
// Secrets come ONLY from the function environment, which Supabase injects automatically:
//   SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY. Never commit or log them.
//
// Gateway JWT check: supabase/config.toml sets [functions.delete-account] verify_jwt = true.
// If the project's ES256 signing key causes the API gateway to 401 valid user tokens, deploy
// with --no-verify-jwt instead. That is safe because this file verifies the caller itself via
// admin.auth.getUser(token) on the Bearer token before any work (see getUser below).
//
// Flow: verify the caller's JWT -> body {confirm:'DELETE'} -> refuse admin -> recent sign-in
//       -> rpc delete_my_account_prepare AS THE USER (supabase_v29_account_deletion.sql)
//       -> v30: best-effort remove the user's game-photos objects (prepare returns photo_paths)
//       -> best-effort auth.admin.signOut(user.id, 'global') to revoke refresh sessions
//       -> service role auth.admin.deleteUser(user.id) -> {ok:true}.
// prepare is idempotent, so if deleteUser fails the client can retry the whole function with
// the same access token (do not sign out on {error:'delete_failed', prepared:true}).
// The pure logic lives in core.mjs (tested by tests/delete_account_fn.test.js).
import { createClient } from 'jsr:@supabase/supabase-js@2.119.2';
import { createHandler } from './core.mjs';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const misconfigured = !SUPABASE_URL || !ANON_KEY || !SERVICE_ROLE_KEY;

const admin = misconfigured ? null : createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function asUser(token: string) {
  return createClient(SUPABASE_URL, ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

const handle = createHandler({
  misconfigured,
  getUser: async (token: string) => {
    const { data, error } = await admin!.auth.getUser(token);
    return { user: data?.user ?? null, error };
  },
  isAdmin: async (token: string) => {
    const { data, error } = await asUser(token).rpc('is_admin');
    return { admin: data === true, error };
  },
  prepare: async (token: string, confirm: string) => {
    const { data, error } = await asUser(token).rpc('delete_my_account_prepare', { p_confirm: confirm });
    return { data, error };
  },
  // v30: photo_paths from prepare. Remove the objects (service role), then their trash rows.
  removePhotos: async (paths: string[]) => {
    for (let i = 0; i < paths.length; i += 100) {
      const batch = paths.slice(i, i + 100);
      const { error } = await admin!.storage.from('game-photos').remove(batch);
      if (error) return { error };
      const { error: tErr } = await admin!.from('game_photo_trash').delete().in('path', batch);
      if (tErr) return { error: tErr };
    }
    return { error: null };
  },
  revokeSessions: async (userId: string) => {
    const { error } = await admin!.auth.admin.signOut(userId, 'global');
    return { error };
  },
  deleteUser: async (userId: string) => {
    const { error } = await admin!.auth.admin.deleteUser(userId);
    return { error };
  },
  log: (...args: unknown[]) => console.error('[delete-account]', ...args),
});

Deno.serve(async (req: Request) => {
  let body: unknown = null;
  if (req.method === 'POST') {
    try { body = await req.text(); } catch (_) { body = null; }
  }
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const out = await handle({ method: req.method, headers, body });
  return new Response(out.body === null ? null : JSON.stringify(out.body), { status: out.status, headers: out.headers });
});
