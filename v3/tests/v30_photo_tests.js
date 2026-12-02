// v30 photo encoding: WebP first, JPEG when canvas WebP encoding fails (iOS Safari answers null or a PNG), and the storage path /
// contentType follow the blob's ACTUAL type. Contract: Backend v30 G1 (backend/v30-game-notes eb77681): thumbs may be .webp or .jpg,
// path regex below, content type matches extension, thumb path differs from the photo path; reason 'thumb_path' -> one retry with null.
// Usage: node v3/tests/v30_photo_tests.js
const assert = require('assert'); const fs = require('fs'); const path = require('path'); const vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'v30_notes.js'), 'utf8');
const SID = '0a0a0a0a-0000-4000-8000-000000000001', UID = 'user-1';
const queue = []; const t = (n, f) => queue.push([n, f]);
const blob = (type, size) => ({ type, size: size || 1000 });
function el() {
  return { hidden: true, innerHTML: '', className: '', style: {}, children: [], textContent: '', classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, getAttribute() { return null; }, addEventListener() {}, querySelector() { return null; }, querySelectorAll() { return []; }, appendChild() {}, contains() { return true; }, focus() {},
    getContext: () => ({ drawImage() {} }), toBlob() {} };
}
// mode: 'webp' (encoder works) | 'null' (webp -> null) | 'png' (webp -> a PNG blob) | 'none' (neither webp nor jpeg)
function env(mode, o) {
  o = o || {};
  const uploads = [], removes = [], notes = [], jpegAsked = [];
  const canvases = [];
  const doc = { readyState: 'complete', body: el(), documentElement: { style: { setProperty() {}, removeProperty() {} }, classList: el().classList }, addEventListener() {}, getElementById() { return null; }, querySelector() { return null; }, querySelectorAll() { return []; },
    createElement: (tag) => { const e = el(); if (tag === 'canvas') { e.toBlob = (cb, type, q) => { canvases.push([e.width, type]); if (type === 'image/jpeg') jpegAsked.push(q);
      if (type === 'image/webp') { if (mode === 'webp') return cb(blob('image/webp', 5000)); if (mode === 'png') return cb(blob('image/png', 9000)); return cb(null); }
      if (type === 'image/jpeg') return cb(mode === 'none' ? null : blob('image/jpeg', o.jpegSize || 7000)); cb(null); }; } return e; } };
  const g = Object.assign({ document: doc, console, Promise, JSON, Date, Math, Number, String, Array, Object, Set, Map, RegExp, Error, Uint8Array, URL, setTimeout: () => 0, clearTimeout() {}, addEventListener() {}, matchMedia: () => ({ matches: true }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    createImageBitmap: async () => ({ width: 4032, height: 3024, close() {} }),
    TallyItV26HistoryEngine: { user: () => ({ id: UID }), entries: () => [], refresh() {} },
    sb: {
      rpc: async (fn, args) => { if (fn !== 'update_game_note') return { data: { ok: false, error: 'not_found' }, error: null }; notes.push(args);
        if (args.p_thumb_path && (o.rejectThumb || (/\.jpg$/.test(args.p_thumb_path) && !o.serverTakesJpgThumb))) return { data: { ok: false, error: 'invalid_input', reason: 'thumb_path', message: 'That thumbnail does not belong to this photo.' }, error: null };
        return { data: { ok: true, game_id: args.p_game_id, note: args.p_note, photo_path: args.p_photo_path, thumb_path: args.p_thumb_path, updated_at: 'now' }, error: null }; },
      storage: { from: () => ({ upload: async (p, b, opt) => { if (o.failThumbUpload && uploads.length === 1) { uploads.push({ path: p, failed: true }); return { data: null, error: { message: 'storage down' } }; } uploads.push({ path: p, type: opt.contentType, size: b.size }); return { data: {}, error: null }; }, remove: async (ps) => { removes.push(ps); return { data: [], error: null }; } }) }
    } }, {});
  g.window = g; g.globalThis = g; vm.createContext(g); vm.runInContext(SRC, g, { filename: 'v30_notes.js' });
  return { V: g.TallyItV30, uploads, removes, notes, canvases, jpegAsked };
}
const EXT = (p) => p.split('.').pop();

// pure encoder
const mk = (map) => async (cv, type) => (map[type] === undefined ? null : map[type]);
t('encodeBlob: WebP success -> webp, ext webp, JPEG never asked', async () => {
  const asked = []; const V = env('webp').V.pure;
  const r = await V.encodeBlob(async (cv, type) => { asked.push(type); return blob(type); }, {}, 0.8);
  assert.strictEqual(r.type, 'image/webp'); assert.strictEqual(r.ext, 'webp'); assert.strictEqual(asked.join(), 'image/webp');
});
t('encodeBlob: WebP -> null falls back to JPEG (ext jpg)', async () => {
  const V = env('webp').V.pure; const r = await V.encodeBlob(mk({ 'image/jpeg': blob('image/jpeg') }), {}, 0.8);
  assert.strictEqual(r.type, 'image/jpeg'); assert.strictEqual(r.ext, 'jpg');
});
t('encodeBlob: WebP -> PNG blob (iOS Safari) is not accepted, JPEG is used', async () => {
  const V = env('webp').V.pure; const r = await V.encodeBlob(mk({ 'image/webp': blob('image/png'), 'image/jpeg': blob('image/jpeg') }), {}, 0.8);
  assert.strictEqual(r.type, 'image/jpeg'); assert.strictEqual(r.ext, 'jpg');
});
t('encodeBlob: JPEG that comes back as another type, or a throwing encoder -> null (never mislabelled)', async () => {
  const V = env('webp').V.pure;
  assert.strictEqual(await V.encodeBlob(mk({ 'image/webp': null, 'image/jpeg': blob('image/png') }), {}, 0.8), null);
  assert.strictEqual(await V.encodeBlob(async () => { throw new Error('x'); }, {}, 0.8), null);
});
t('extFor: type decides the extension', async () => { const V = env('webp').V.pure; assert.strictEqual(V.extFor('image/jpeg'), 'jpg'); assert.strictEqual(V.extFor('image/webp'), 'webp'); assert.strictEqual(V.extFor('image/png'), 'webp'); });

// processImage + upload + save, whole path
t('WebP success: photo and thumbnail are WebP, uploaded as .webp, update_game_note carries .webp paths', async () => {
  const e = env('webp'); const ph = await e.V._processImage({}); 
  assert.strictEqual(ph.type, 'image/webp'); assert.strictEqual(ph.thumbType, 'image/webp'); assert.ok(ph.thumb);
  const r = await e.V._saveNote(SID, 'hi', ph, null);
  assert.ok(r.ok); assert.strictEqual(e.uploads.length, 2);
  assert.ok(e.uploads.every((u) => u.type === 'image/webp' && EXT(u.path) === 'webp'));
  assert.strictEqual(EXT(e.notes[0].p_photo_path), 'webp'); assert.strictEqual(EXT(e.notes[0].p_thumb_path), 'webp'); assert.strictEqual(e.notes.length, 1);
  assert.ok(e.jpegAsked.length === 0, 'no JPEG encode when WebP works');
});
for (const mode of ['null', 'png']) {
  t('WebP fails (' + mode + '): photo AND thumbnail are JPEG, uploaded as .jpg with image/jpeg, nothing dropped (server takes .jpg thumbs)', async () => {
    const e = env(mode, { serverTakesJpgThumb: true }); const ph = await e.V._processImage({});
    assert.strictEqual(ph.type, 'image/jpeg'); assert.strictEqual(ph.thumbType, 'image/jpeg'); assert.ok(ph.thumb, 'thumbnail kept');
    const r = await e.V._saveNote(SID, null, ph, null);
    assert.ok(r.ok); assert.strictEqual(e.uploads.length, 2);
    assert.ok(e.uploads.every((u) => u.type === 'image/jpeg' && EXT(u.path) === 'jpg'), JSON.stringify(e.uploads));
    assert.strictEqual(EXT(e.notes[0].p_photo_path), 'jpg'); assert.strictEqual(EXT(e.notes[0].p_thumb_path), 'jpg');
    assert.ok(e.notes[0].p_thumb_path.startsWith(SID + '/') && e.notes[0].p_photo_path.startsWith(SID + '/'));
    assert.strictEqual(e.notes.length, 1); assert.strictEqual(e.removes.length, 0);
  });
}
t('WebP fails, server (today) rejects a .jpg thumbnail: one retry without it, photo + note saved, orphan thumb removed', async () => {
  const e = env('null'); const ph = await e.V._processImage({});
  const r = await e.V._saveNote(SID, 'Robber night', ph, null);
  assert.ok(r.ok, JSON.stringify(r)); assert.strictEqual(e.notes.length, 2);
  assert.ok(/\.jpg$/.test(e.notes[0].p_thumb_path)); assert.strictEqual(e.notes[1].p_thumb_path, null);
  assert.strictEqual(e.notes[1].p_photo_path, e.notes[0].p_photo_path); assert.strictEqual(e.notes[1].p_note, 'Robber night');
  assert.strictEqual(JSON.stringify(e.removes), JSON.stringify([[e.notes[0].p_thumb_path]]));
});
t('contract: paths match the server regex, thumb path differs from the photo path (WebP and JPEG)', async () => {
  for (const mode of ['webp', 'null']) {
    const e = env(mode, { serverTakesJpgThumb: true }); const ph = await e.V._processImage({}); await e.V._saveNote(SID, null, ph, null);
    const [a, b] = e.uploads.map((u) => u.path); const RE = e.V.pure.PATH_RE;
    assert.ok(RE.test(a) && RE.test(b), a + ' ' + b);
    assert.notStrictEqual(a, b); assert.ok(!/\.jpeg$|_thumb|[A-F]/.test(a + b), 'lowercase, .jpg not .jpeg, no _thumb');
    assert.strictEqual(a.split('/')[0], SID); assert.strictEqual(b.split('/')[0], SID); assert.notStrictEqual(a.split('/')[1].split('.')[0], b.split('/')[1].split('.')[0], 'new uuid for the thumb');
    assert.ok(e.uploads.every((u) => (EXT(u.path) === 'jpg') === (u.type === 'image/jpeg') && u.size <= 1048576));
  }
});
t('order: photo uploaded first, then thumb, then update_game_note; photo and thumb types are independent', async () => {
  const e = env('webp'); const ph = await e.V._processImage({}); ph.thumbType = 'image/jpeg'; // a JPEG thumb beside a WebP photo
  await e.V._saveNote(SID, null, ph, null);
  assert.strictEqual(EXT(e.uploads[0].path), 'webp'); assert.strictEqual(e.uploads[0].path, e.notes[0].p_photo_path); assert.strictEqual(EXT(e.uploads[1].path), 'jpg'); assert.strictEqual(e.uploads[1].type, 'image/jpeg'); assert.strictEqual(e.uploads[1].path, e.notes[0].p_thumb_path);
});
t('thumb upload fails: update_game_note is sent with p_thumb_path null, photo and note saved, no retry', async () => {
  const e = env('webp', { failThumbUpload: true }); const ph = await e.V._processImage({});
  const r = await e.V._saveNote(SID, 'n', ph, null);
  assert.ok(r.ok); assert.strictEqual(e.notes.length, 1); assert.strictEqual(e.notes[0].p_thumb_path, null); assert.ok(e.notes[0].p_photo_path); assert.strictEqual(e.removes.length, 0);
});
t('reason thumb_path on a .webp thumb (SQL not live / server refuses it): one retry with null, never a loop', async () => {
  const e = env('webp', { rejectThumb: true }); const ph = await e.V._processImage({});
  const r = await e.V._saveNote(SID, 'n', ph, null);
  assert.ok(r.ok); assert.strictEqual(e.notes.length, 2); assert.ok(/\.webp$/.test(e.notes[0].p_thumb_path)); assert.strictEqual(e.notes[1].p_thumb_path, null); assert.strictEqual(e.notes[1].p_photo_path, e.notes[0].p_photo_path);
});
t('thumb_path error persists even with null (cannot): result is returned after exactly one retry', async () => {
  const e = env('webp', { rejectThumb: true }); const ph = await e.V._processImage({}); ph.thumb = null;
  const r = await e.V._saveNote(SID, 'n', ph, null); assert.ok(r.ok); assert.strictEqual(e.notes.length, 1);
});
t('WebP fails: the photo still obeys the 1 MB limit (JPEG quality ladder, then smaller)', async () => {
  const e = env('null', { jpegSize: 1500000 }); let err = null; try { await e.V._processImage({}); } catch (x) { err = x; }
  assert.ok(err && err.message === 'too_big'); assert.ok(e.jpegAsked.length >= 8, 'tried every quality on several sizes');
});
t('neither WebP nor JPEG can be encoded: the photo is refused (too_big), never a mislabelled file', async () => {
  const e = env('none'); let err = null; try { await e.V._processImage({}); } catch (x) { err = x; } assert.ok(err); assert.strictEqual(e.uploads.length, 0);
});
t('a .webp thumbnail is never retried or removed, even when the note save is rejected for another reason', async () => {
  const e = env('webp'); const ph = await e.V._processImage({});
  const bad = 'x'.repeat(600); const r = await e.V._saveNote(SID, bad, ph, null);
  assert.strictEqual(r.reason, 'note_too_long'); assert.strictEqual(e.notes.length, 0); assert.strictEqual(e.uploads.length, 0);
});

(async () => { let pass = 0, fail = 0; for (const [n, f] of queue) { try { await f(); pass++; console.log('PASS ' + n); } catch (e) { fail++; console.log('FAIL ' + n + ' :: ' + (e && e.message)); } } console.log(pass + ' passed, ' + fail + ' failed'); process.exit(fail ? 1 : 0); })();
