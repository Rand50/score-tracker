// TallyIt sweep-game-photos Edge Function: pure core (no Deno, no network). index.ts wires real deps.
// Node-testable: tests/sweep_game_photos_fn.test.js imports this file.
//
// Purpose: orphaned photos and thumbnails never pile up in the private 'game-photos' bucket.
//   Pass 1 (trash):   every path queued in public.game_photo_trash is removed from the bucket, then its row.
//   Pass 2 (orphans): every game-photos object older than 7 days that no game_notes.photo_path or
//                     thumb_path references (and that is not queued in trash) is removed.
//   Paths follow the v30 contract {game uuid}/{uuid}.webp|.jpg; any other name is skipped and counted.
//
// POST  x-sweep-secret: <SWEEP_GAME_PHOTOS_SECRET>   body {"dry_run":false, "batch_size":100, "max_batches":10}
//   dry_run defaults to TRUE: only an explicit "dry_run": false deletes anything.
//   200 {ok:true, dry_run, batch_size, max_batches, grace_seconds, trash:{...}, orphans:{...}}
//   502 {ok:false, error:'partial', ...same counts}   some batch failed (rows/objects of that batch kept)
//   400 {ok:false, error:'bad_request'}               body is not a JSON object
//   401 {ok:false, error:'unauthorized'}              no x-sweep-secret header (user JWTs, anon/service keys
//                                                     in Authorization are ignored: they never grant access)
//   403 {ok:false, error:'forbidden'}                 wrong secret (constant-time compare)
//   405 {ok:false, error:'method_not_allowed'}        anything but POST (no CORS: server-to-server only)
//   500 {ok:false, error:'misconfigured'}             secret or Supabase env missing / secret shorter than 32
//
// Safety contracts (tests/sweep_game_photos_fn.test.js):
//   - Never delete an object a game_notes row references, even if it is queued in trash: references are
//     re-checked (deps.referenced) right before every Storage delete batch.
//   - A queued path that is referenced again is DROPPED FROM THE QUEUE and its object is kept (same rule as
//     v30 update_game_note, which deletes the trash row when a path is referenced again). If the note later
//     lets it go, the v30 trigger queues it again.
//   - A trash row is deleted only after the Storage delete of its path succeeded or reported it missing
//     (Storage remove() returns the objects it deleted; a path absent from that list was not found).
//     A Storage error keeps the rows; the next run retries them.
//   - Batches walk by path (keyset cursor), so a failed batch is skipped for the rest of the run, not retried
//     in a loop. A run stops after max_batches per pass and reports more:true when it hit the cap.

export const GRACE_SECONDS = 7 * 24 * 60 * 60;
export const DEFAULT_BATCH = 100;
export const MAX_BATCH = 1000;
export const DEFAULT_MAX_BATCHES = 10;
export const MAX_MAX_BATCHES = 100;
export const MIN_SECRET_LENGTH = 32;
export const SECRET_HEADER = 'x-sweep-secret';

export const PHOTO_PATH = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(webp|jpg)$/;
export const isPhotoPath = (p) => typeof p === 'string' && PHOTO_PATH.test(p);

// Constant-time string compare: the loop always runs over the longer input and folds the length
// difference into the result, so timing does not reveal where the first mismatch is.
export function safeEqual(a, b) {
  const enc = new TextEncoder();
  const x = enc.encode(String(a ?? ''));
  const y = enc.encode(String(b ?? ''));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

function header(req, name) {
  const h = (req && req.headers) || {};
  const k = Object.keys(h).find((key) => key.toLowerCase() === name);
  return k === undefined ? undefined : h[k];
}

// -> null when allowed, else {status, error}
export function checkAuth(req, secret) {
  if (typeof secret !== 'string' || secret.length < MIN_SECRET_LENGTH) return { status: 500, error: 'misconfigured' };
  const got = header(req, SECRET_HEADER);
  if (typeof got !== 'string' || got.length === 0) return { status: 401, error: 'unauthorized' };
  if (!safeEqual(got, secret)) return { status: 403, error: 'forbidden' };
  return null;
}

function clampInt(v, def, lo, hi) {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : NaN;
  if (!Number.isFinite(n)) return def;
  return Math.min(Math.max(Math.trunc(n), lo), hi);
}

export function parseOptions(body) {
  const b = body && typeof body === 'object' ? body : {};
  return {
    dryRun: b.dry_run !== false,
    batchSize: clampInt(b.batch_size, DEFAULT_BATCH, 1, MAX_BATCH),
    maxBatches: clampInt(b.max_batches, DEFAULT_MAX_BATCHES, 1, MAX_MAX_BATCHES),
  };
}

const errCode = (e) => (e && (e.code || e.status || e.statusCode || e.message)) || 'error';
const okData = (r) => r && !r.error && r.data && r.data.ok === true;
const sumBytes = (items) => items.reduce((s, it) => s + (Number.isFinite(it.bytes) ? it.bytes : 0), 0);

/**
 * deps (each returns {data, error}; data shapes are the v31 RPCs in supabase_v31_photo_sweep.sql):
 *   listTrash(limit, after)               -> {ok, items:[{path, referenced, in_storage, bytes}]}
 *   listOrphans(limit, after, graceSecs)  -> {ok, grace_seconds, items:[{path, bytes, created_at}]}
 *   referenced(paths)                     -> {ok, referenced:[path]}
 *   forgetTrash(paths)                    -> {ok, deleted}
 *   removeObjects(paths)                  -> data = array of removed objects [{name}] (Storage remove())
 *   log(...)                              optional, never given secrets
 */
export async function runSweep(deps, opts) {
  const log = deps.log || (() => {});
  const { dryRun, batchSize, maxBatches } = opts;
  const trash = { batches: 0, scanned: 0, candidates: 0, referenced_skipped: 0, invalid: 0, bytes: 0,
    deleted: 0, not_found: 0, rows_removed: 0, referenced_dropped: 0, errors: 0, more: false };
  const orphans = { batches: 0, scanned: 0, candidates: 0, referenced_skipped: 0, unrecognized: 0, bytes: 0,
    deleted: 0, not_found: 0, errors: 0, more: false };

  // Re-check references just before a Storage delete. -> {keep:Set, ok}
  async function recheck(paths) {
    const r = await deps.referenced(paths);
    if (!okData(r) || !Array.isArray(r.data.referenced)) return { ok: false, keep: new Set() };
    return { ok: true, keep: new Set(r.data.referenced) };
  }
  // -> {ok, found}
  async function remove(paths) {
    const r = await deps.removeObjects(paths);
    if (!r || r.error) return { ok: false, err: r && r.error };
    const removed = Array.isArray(r.data) ? r.data.map((o) => (o && (o.name || o.path)) || o) : [];
    const found = paths.filter((p) => removed.includes(p)).length;
    return { ok: true, found };
  }

  // ---- Pass 1: game_photo_trash
  let after = null;
  for (let i = 0; i < maxBatches; i++) {
    const r = await deps.listTrash(batchSize, after);
    if (!okData(r) || !Array.isArray(r.data.items)) { trash.errors++; log('listTrash error', errCode(r && r.error)); break; }
    const items = r.data.items;
    if (!items.length) break;
    trash.batches++;
    trash.scanned += items.length;
    after = items[items.length - 1].path;
    const valid = items.filter((it) => isPhotoPath(it.path));
    trash.invalid += items.length - valid.length;          // malformed queue rows are left alone
    const ref = valid.filter((it) => it.referenced === true);
    const cand = valid.filter((it) => it.referenced !== true);
    if (dryRun) {
      trash.referenced_skipped += ref.length;
      trash.candidates += cand.length;
      trash.bytes += sumBytes(cand);
    } else {
      const rc = cand.length ? await recheck(cand.map((it) => it.path)) : { ok: true, keep: new Set() };
      if (!rc.ok) { trash.errors++; log('referenced check failed (trash)'); }
      else {
        const nowRef = cand.filter((it) => rc.keep.has(it.path));
        const del = cand.filter((it) => !rc.keep.has(it.path));
        const drop = [...ref, ...nowRef].map((it) => it.path);
        trash.referenced_skipped += drop.length;
        trash.candidates += del.length;
        if (drop.length) {
          const f = await deps.forgetTrash(drop);
          if (okData(f)) trash.referenced_dropped += Number(f.data.deleted) || 0;
          else { trash.errors++; log('forgetTrash (referenced) error', errCode(f && f.error)); }
        }
        if (del.length) {
          const paths = del.map((it) => it.path);
          const rm = await remove(paths);
          if (!rm.ok) { trash.errors++; log('storage remove error (trash)', errCode(rm.err), paths.length); }
          else {
            trash.deleted += rm.found;
            trash.not_found += paths.length - rm.found;
            trash.bytes += sumBytes(del);
            const f = await deps.forgetTrash(paths);
            if (okData(f)) trash.rows_removed += Number(f.data.deleted) || 0;
            else { trash.errors++; log('forgetTrash error', errCode(f && f.error)); }
          }
        }
      }
    }
    if (items.length < batchSize) break;
    if (i === maxBatches - 1) trash.more = true;
  }

  // ---- Pass 2: unreferenced objects older than the grace period
  after = null;
  let grace = GRACE_SECONDS;
  for (let i = 0; i < maxBatches; i++) {
    const r = await deps.listOrphans(batchSize, after, GRACE_SECONDS);
    if (!okData(r) || !Array.isArray(r.data.items)) { orphans.errors++; log('listOrphans error', errCode(r && r.error)); break; }
    if (Number.isFinite(r.data.grace_seconds)) grace = r.data.grace_seconds;
    const items = r.data.items;
    if (!items.length) break;
    orphans.batches++;
    orphans.scanned += items.length;
    after = items[items.length - 1].path;
    const valid = items.filter((it) => isPhotoPath(it.path));
    orphans.unrecognized += items.length - valid.length;   // not our naming contract: never touched
    if (dryRun) {
      orphans.candidates += valid.length;
      orphans.bytes += sumBytes(valid);
    } else if (valid.length) {
      const rc = await recheck(valid.map((it) => it.path));
      if (!rc.ok) { orphans.errors++; log('referenced check failed (orphans)'); }
      else {
        const del = valid.filter((it) => !rc.keep.has(it.path));
        orphans.referenced_skipped += valid.length - del.length;
        orphans.candidates += del.length;
        if (del.length) {
          const paths = del.map((it) => it.path);
          const rm = await remove(paths);
          if (!rm.ok) { orphans.errors++; log('storage remove error (orphans)', errCode(rm.err), paths.length); }
          else {
            orphans.deleted += rm.found;
            orphans.not_found += paths.length - rm.found;
            orphans.bytes += sumBytes(del);
          }
        }
      }
    }
    if (items.length < batchSize) break;
    if (i === maxBatches - 1) orphans.more = true;
  }

  return { dry_run: dryRun, batch_size: batchSize, max_batches: maxBatches, grace_seconds: grace, trash, orphans };
}

function reply(status, body) {
  return { status, body, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } };
}

/**
 * deps: everything runSweep needs, plus
 *   secret          the SWEEP_GAME_PHOTOS_SECRET value (string; never logged or returned)
 *   misconfigured   true when the Supabase env is missing
 */
export function createHandler(deps) {
  const log = deps.log || (() => {});
  return async function handle(req) {
    try {
      const method = String((req && req.method) || '').toUpperCase();
      if (method !== 'POST') return reply(405, { ok: false, error: 'method_not_allowed' });
      const denied = checkAuth(req, deps.secret);
      if (denied) return reply(denied.status, { ok: false, error: denied.error });
      if (deps.misconfigured) return reply(500, { ok: false, error: 'misconfigured' });
      let body = req.body;
      if (body === undefined || body === null || (typeof body === 'string' && body.trim() === '')) body = {};
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch (_) { return reply(400, { ok: false, error: 'bad_request', message: 'Body must be JSON.' }); }
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { ok: false, error: 'bad_request', message: 'Body must be a JSON object.' });
      const out = await runSweep(deps, parseOptions(body));
      const errors = out.trash.errors + out.orphans.errors;
      log('done', JSON.stringify({ dry_run: out.dry_run, trash: out.trash, orphans: out.orphans }));
      return errors ? reply(502, { ok: false, error: 'partial', ...out }) : reply(200, { ok: true, ...out });
    } catch (e) {
      log('unhandled', e && e.message);
      return reply(500, { ok: false, error: 'server_error' });
    }
  };
}
