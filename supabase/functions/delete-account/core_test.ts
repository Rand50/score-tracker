// Deno smoke test for the pure core (the full suite is tests/delete_account_fn.test.js under Node).
// Run: deno test supabase/functions/delete-account/core_test.ts
import { createHandler } from './core.mjs';

function assertEq(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
}
const now = Date.parse('2026-11-28T18:00:00Z');
const token = 'h.' + btoa(JSON.stringify({ sub: 'u1' })).replace(/=+$/, '') + '.s';
function mk(lastSignIn: number, admin = false) {
  const calls: string[] = [];
  const handle = createHandler({
    now: () => now,
    getUser: async () => ({ user: { id: 'u1', last_sign_in_at: new Date(lastSignIn).toISOString() }, error: null }),
    isAdmin: async () => ({ admin, error: null }),
    prepare: async () => { calls.push('prepare'); return { data: { ok: true }, error: null }; },
    deleteUser: async () => { calls.push('deleteUser'); return { error: null }; },
  });
  return { handle, calls };
}
const req = { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: '{"confirm":"DELETE"}' };

Deno.test('recent sign-in deletes', async () => {
  const m = mk(now - 60_000); const r = await m.handle(req);
  assertEq(r.status, 200); assertEq(m.calls, ['prepare', 'deleteUser']);
});
Deno.test('stale sign-in -> reauth_required', async () => {
  const m = mk(now - 3_600_000); const r = await m.handle(req);
  assertEq(r.body, { ok: false, error: 'reauth_required', message: 'Sign in again, then retry within 10 minutes.' }); assertEq(m.calls, []);
});
Deno.test('admin refused', async () => {
  const m = mk(now - 60_000, true); const r = await m.handle(req);
  assertEq(r.status, 403); assertEq(m.calls, []);
});
