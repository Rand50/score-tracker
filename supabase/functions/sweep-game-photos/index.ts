// TallyIt sweep-game-photos Edge Function (Supabase, Deno). Removes orphaned game-photos objects.
// Deploy (Release & QA only, needs Rand's own words at ship time):
//   supabase functions deploy sweep-game-photos --no-verify-jwt --project-ref lezfdnqqfejqyxqwlcfg
// Secrets come ONLY from the function environment. Never commit or log them.
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY   injected by Supabase
//   SWEEP_GAME_PHOTOS_SECRET                  set once by QA: supabase secrets set (>= 32 chars, random)
//
// Who may call it: only a caller holding SWEEP_GAME_PHOTOS_SECRET in the x-sweep-secret header
// (pg_cron reads it from Vault; QA reads it from a mode-600 file). Checked in constant time BEFORE any
// database or Storage call. The Authorization header is ignored: a valid user JWT, the anon key or the
// publishable key never grants access.
// verify_jwt = false (supabase/config.toml): the gateway's JWT check would accept ANY signed-in user's
// token, so it adds no protection here, and it would force pg_cron to carry a JWT (the new sb_publishable /
// sb_secret keys are not JWTs). The secret header is the gate.
//
// Needs supabase_v31_photo_sweep.sql (four service_role-only RPCs). Pure logic: core.mjs.
import { createClient } from 'jsr:@supabase/supabase-js@2.119.2';
import { createHandler } from './core.mjs';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const SECRET = Deno.env.get('SWEEP_GAME_PHOTOS_SECRET') ?? '';
const misconfigured = !SUPABASE_URL || !SERVICE_ROLE_KEY;
const BUCKET = 'game-photos';

const admin = misconfigured ? null : createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const handle = createHandler({
  misconfigured,
  secret: SECRET,
  listTrash: (limit: number, after: string | null) =>
    admin!.rpc('sweep_photos_list_trash', { p_limit: limit, p_after: after }),
  listOrphans: (limit: number, after: string | null, grace: number) =>
    admin!.rpc('sweep_photos_list_orphans', { p_limit: limit, p_after: after, p_grace_seconds: grace }),
  referenced: (paths: string[]) => admin!.rpc('sweep_photos_referenced', { p_paths: paths }),
  forgetTrash: (paths: string[]) => admin!.rpc('sweep_photos_forget_trash', { p_paths: paths }),
  // Storage remove() returns the objects it deleted; a path missing from data was not found (treated as done).
  removeObjects: (paths: string[]) => admin!.storage.from(BUCKET).remove(paths),
  log: (...args: unknown[]) => console.log('[sweep-game-photos]', ...args),
});

Deno.serve(async (req: Request) => {
  let body: unknown = null;
  if (req.method === 'POST') {
    try { body = await req.text(); } catch (_) { body = null; }
  }
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
  const out = await handle({ method: req.method, headers, body });
  return new Response(JSON.stringify(out.body), { status: out.status, headers: out.headers });
});
