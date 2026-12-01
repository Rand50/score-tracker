// v30 game notes + posting: pure helpers in v3/v30_notes.js. Usage: node v3/tests/v30_notes_tests.js
const V = require('../v30_notes.js');
let pass = 0, fail = 0;
const t = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); } };

t('fitSize: 4032x3024 -> 1600x1200', JSON.stringify(V.fitSize(4032, 3024, 1600)) === '{"w":1600,"h":1200}', V.fitSize(4032, 3024, 1600));
t('fitSize: portrait 3024x4032 -> 1200x1600', JSON.stringify(V.fitSize(3024, 4032)) === '{"w":1200,"h":1600}');
t('fitSize: small photos are never upscaled', JSON.stringify(V.fitSize(800, 600)) === '{"w":800,"h":600}');
t('fitSize: bad input stays >= 1px', V.fitSize(0, NaN).w === 1 && V.fitSize(0, NaN).h === 1);
t('cropSquare: centre square of a landscape photo', JSON.stringify(V.cropSquare(400, 300)) === '{"sx":50,"sy":0,"s":300}');
t('cropSquare: portrait', JSON.stringify(V.cropSquare(300, 500)) === '{"sx":0,"sy":100,"s":300}');

t('probe: PGRST202 = v30 absent', V.classifyProbe({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.get_game_note' } }) === false);
t('probe: 42883 = v30 absent', V.classifyProbe({ data: null, error: { code: '42883', message: 'function public.get_game_note(uuid) does not exist' } }) === false);
t('probe: message only = v30 absent', V.classifyProbe({ data: null, error: { message: 'Could not find the function public.get_game_note(p_game_id) in the schema cache' } }) === false);
t('probe: {ok:false, not_found} = v30 live', V.classifyProbe({ data: { ok: false, error: 'not_found' }, error: null }) === true);
t('probe: network error = unknown', V.classifyProbe({ data: null, error: { message: 'TypeError: Failed to fetch' } }) === null);
t('probe: no answer = unknown', V.classifyProbe(null) === null && V.classifyProbe({ data: null, error: null }) === null);

const now = 1000000;
t('urlFresh: inside expires_at minus 15 s slack', V.urlFresh({ url: 'u', expires_at: now + 60000 }, now) === true);
t('urlFresh: within the last 15 s counts as expired', V.urlFresh({ url: 'u', expires_at: now + 10000 }, now) === false);
t('urlFresh: past expires_at is never reused', V.urlFresh({ url: 'u', expires_at: now - 1 }, now) === false);
t('urlFresh: missing entry', V.urlFresh(null, now) === false && V.urlFresh({ expires_at: now + 1e6 }, now) === false);
t('URL_TTL is 600 s (backend default, max 3600)', V.URL_TTL === 600);

t('clampNote: 500 characters max', V.clampNote('x'.repeat(700)).length === 500 && V.NOTE_MAX === 500);
t('clampNote: CRLF -> LF', V.clampNote('a\r\nb\rc') === 'a\nb\nc');
t('noteOut: blank -> null, trimmed otherwise', V.noteOut('   \n ') === null && V.noteOut('  hi ') === 'hi' && V.noteOut(null) === null);
t('photoPath: <game id>/<uuid>.<ext>', V.photoPath('g', 'u', 'webp') === 'g/u.webp' && V.photoPath('g', 'u', 'jpg') === 'g/u.jpg' && V.photoPath('g', 'u') === 'g/u.webp');

t('marks: posted then photo', JSON.stringify(V.marksFor({ is_posted: true, has_note: true, has_photo: true })) === '["posted","photo"]');
t('marks: note only', JSON.stringify(V.marksFor({ is_posted: false, has_note: true })) === '["note"]');
t('marks: nothing for a plain private game', V.marksFor({ is_posted: false }).length === 0 && V.marksFor(null).length === 0);
t('marks: the F1 sheet drops the posted mark (every game there is posted)', JSON.stringify(V.marksFor({ is_posted: true, has_note: true }, { noPosted: true })) === '["note"]');
t('marks aria: posted + photo', V.marksAria(['posted', 'photo']) === 'Posted to friends. Has a photo.');
t('marks aria: note', V.marksAria(['note']) === 'Has a note.');

const rec = V.recordFromSummary({ game_id: 'g1', game_type: 'hearts', version: 'Standard', ended_at: '2026-11-29T20:00:00Z', winner_name: 'Maya', recorder_id: 'r1', recorder_name: 'Audrey',
  is_posted: true, has_note: true, has_photo: false, i_played: false, players: [{ display_name: 'Maya', score: 38, is_winner: true }, { display_name: 'Audrey', score: 61 }] });
t('recordFromSummary: History record shape (guests by name, scores, recorder)', rec.id === 'g1' && rec.sharedGameId === 'g1' && rec.type === 'hearts' && rec.players.length === 2 && rec.players[0].name === 'Maya' && rec.players[1].score === 61 && rec.createdBy === 'r1' && rec.sharedByName === 'Audrey' && rec.endTime === '2026-11-29T20:00:00Z');
t('recordFromSummary: carries the flags, no account ids', rec._v30.is_posted && rec._v30.has_note && !rec._v30.has_photo && !rec._v30.i_played && !('user_id' in rec.players[0]));
t('limits: 1600 edge, under 1 MB, 176 thumb', V.PHOTO_EDGE === 1600 && V.PHOTO_MAX_BYTES === 1000000 && V.THUMB_EDGE === 176);

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
