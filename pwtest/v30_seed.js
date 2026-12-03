// v30 test data shared by pwtest/v30_notes.js and the device sweep: Rand (signed in), friends Audrey (14 posted games) and Zach (none).
const ME = 'aaaaaaaa-1111-4000-8000-000000000001', AUD = 'aaaaaaaa-2222-4000-8000-000000000002', ZED = 'aaaaaaaa-3333-4000-8000-000000000003';
const gid = (n) => 'bbbbbbbb-0000-4000-8000-' + String(n).padStart(12, '0');
const iso = (h) => new Date(Date.now() - h * 3600e3).toISOString();
function seed() {
  const games = [], parts = [], notes = {};
  const add = (n, by, type, hrs, ps, posted, note) => {
    const id = gid(n);
    games.push({ id, client_game_id: 'cg-' + n, created_by: by, game_type: type, version: null, winner: ps[0][0], started_at: iso(hrs + 1), ended_at: iso(hrs), created_at: iso(hrs), is_posted: posted, posted_at: posted ? iso(hrs) : null,
      has_note: !!note, has_photo: !!(note && note.photo_path), payload: { players: ps.map((p) => ({ name: p[0], score: p[1] })), rounds: [] } });
    ps.forEach((p, i) => parts.push({ id: 'p-' + n + '-' + i, game_id: id, user_id: p[2] || null, display_name: p[0], score: p[1], is_winner: i === 0, seat_order: i }));
    if (note) notes[id] = Object.assign({ updated_at: iso(hrs) }, note);
  };
  // 1: Rand recorded, posted, note + photo. 2: Audrey recorded, Rand played, posted, note. 3..14: Audrey's posted games without Rand (12). 15: Audrey private.
  add(1, ME, 'catan', 30, [['Rand', 10, ME], ['Audrey', 8, AUD], ['Kit', 6]], true, { note: 'Longest Road swung twice.', photo_path: gid(1) + '/cccccccc-0000-4000-8000-000000000001.webp', thumb_path: gid(1) + '/cccccccc-0000-4000-8000-000000000002.webp' });
  add(2, AUD, 'qwirkle', 40, [['Audrey', 233, AUD], ['Rand', 201, ME]], true, { note: 'Two Qwirkles for Audrey.' });
  for (let i = 3; i <= 14; i++) add(i, AUD, i % 2 ? 'hearts' : 'carcassonne', 50 + i, [['Audrey', i % 2 ? 40 : 112, AUD], ['Maya', i % 2 ? 61 : 104], ['Zach', i % 2 ? 90 : 87]], true, i === 3 ? { note: 'Maya shot the moon.' } : null);
  add(15, AUD, 'spoons', 70, [['Audrey', 0, AUD], ['Maya', 0]], false, { note: 'Private one.' });
  return {
    sdb: { profiles: [{ id: ME, display_name: 'Rand', email: 'rand@example.com', friend_code: 'RAND-4821' }, { id: AUD, display_name: 'Audrey', email: 'aud@example.com', friend_code: 'AUD-4821' }, { id: ZED, display_name: 'Zach', email: 'zach@example.com', friend_code: 'ZCH-1177' }],
      friendships: [{ id: 'f-a', requester_id: ME, addressee_id: AUD, status: 'accepted', created_at: iso(100), updated_at: iso(100) }, { id: 'f-z', requester_id: ZED, addressee_id: ME, status: 'accepted', created_at: iso(90), updated_at: iso(90) }],
      games, game_participants: parts },
    v30: { notes, objects: Object.fromEntries(Object.values(notes).flatMap((n) => [n.photo_path, n.thumb_path].filter(Boolean)).map((p) => [p, { type: 'image/webp', size: 1000 }])), signs: 0 }
  };
}

// Friends Feed data: seed() plus Dee (not Rand's friend) posting a game Zach played, Zach's own posts, a long note, and a game
// no friend played (must never show). Feed order: newest posted first. opts.noFriends / opts.noPosts give the two empty states.
const DEE = 'aaaaaaaa-4444-4000-8000-000000000004';
function feedSeed(opts) {
  opts = opts || {}; const s = seed(); const d = s.sdb;
  d.profiles.push({ id: DEE, display_name: 'Dee', email: 'dee@example.com', friend_code: 'DEE-5512' });
  const add = (n, by, type, hrs, ps, note) => {
    const id = gid(n); d.games.push({ id, client_game_id: 'cg-' + n, created_by: by, game_type: type, version: null, winner: ps[0][0], started_at: iso(hrs + 1), ended_at: iso(hrs), created_at: iso(hrs), is_posted: true, posted_at: iso(hrs), has_note: !!note, has_photo: !!(note && note.photo_path), payload: { players: ps.map((p) => ({ name: p[0], score: p[1] })), rounds: [] } });
    ps.forEach((p, i) => d.game_participants.push({ id: 'p-' + n + '-' + i, game_id: id, user_id: p[2] || null, display_name: p[0], score: p[1], is_winner: i === 0, seat_order: i }));
    if (note) { s.v30.notes[id] = Object.assign({ updated_at: iso(hrs) }, note); [note.photo_path, note.thumb_path].filter(Boolean).forEach((p) => { s.v30.objects[p] = { type: 'image/webp', size: 1000 }; }); }
  };
  const ph = (n) => ({ photo_path: gid(n) + '/dddddddd-0000-4000-8000-' + String(n).padStart(10, '0') + '01.webp', thumb_path: gid(n) + '/dddddddd-0000-4000-8000-' + String(n).padStart(10, '0') + '02.webp' });
  add(16, DEE, 'nertz', 2, [['Dee', 94, DEE], ['Zach', 81, ZED], ['Kit', 60]], Object.assign({ note: 'Zach\u2019s first time at our table. He went out first twice.' }, ph(16)));
  add(17, ZED, 'flip7', 5, [['Zach', 212, ZED], ['Rand', 187, ME], ['Audrey', 164, AUD]], Object.assign({ note: 'First bust-free round in weeks. ' + 'Zach called seven cards on the last round and nobody believed him until the flip, and then the whole table went quiet for a second before the cheering started. Rematch next Friday at Audrey\u2019s, bring snacks this time and the spare deck.' }, ph(17)));
  add(18, ZED, 'rummikub', 26, [['Zach', 0, ZED], ['Maya', -34], ['Kit', -52]], ph(18));
  add(20, DEE, 'catan', 4, [['Dee', 10, DEE], ['Rand', 8, ME], ['Lee', 6]], { note: 'Rand sat in, nobody else Rand knows.' }); // I sat in it but no friend played or recorded: never in the feed
  add(21, ME, 'catan', 1, [['Rand', 10, ME], ['Audrey', 8, AUD], ['Kit', 6]], { note: 'Longest Road swung twice.' }); // my own posted game: is_mine, first in the Feed
  // seed() also has game 1 (Rand, posted, 30h): unpost it here so the Feed has exactly one own card (21)
  d.games.forEach((g) => { if (g.id === gid(1)) { g.is_posted = false; g.posted_at = null; } });
  add(19, DEE, 'spoons', 3, [['Dee', 0, DEE], ['Lee', 0]], { note: 'Nobody Rand knows played this one.' }); // no friend of Rand played: never in the feed
  if (opts.noFriends) d.friendships = [];
  if (opts.noPosts) d.games.forEach((g) => { g.is_posted = false; g.posted_at = null; }); // including my own posts, so the empty state is truly empty
  return s;
}

// addInitScript body: seed once per tab session
function init([s, v30, feed]) {
  if (sessionStorage.getItem('__seeded')) return;
  sessionStorage.setItem('__seeded', '1'); sessionStorage.setItem('__social_mode', 'migrated');
  sessionStorage.setItem('__sdb', JSON.stringify(s.sdb)); sessionStorage.setItem('__v30db', JSON.stringify(s.v30));
  if (v30) sessionStorage.setItem('__v30', 'on');
  if (feed) sessionStorage.setItem('__v30_feed', 'on');
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function start(P, g, names = ['Audrey', 'Kit']) {
  await P.evaluate(([g, names]) => { try { window.discardGame && window.discardGame(); } catch (_) {} window.showView('new'); window.quickStart(g);
    // Fill up to names.length players in total (chips already present count), skipping names already on a chip.
    const chips = () => [...document.querySelectorAll('#player-chips .player-chip')];
    for (const nm of names) { if (chips().length >= names.length) break; if (chips().some(c => c.textContent.includes(nm))) continue; const i = document.getElementById('new-player-name'); if (i) { i.value = nm; window.addPlayer(); } } }, [g, names]);
  await sleep(300); await P.evaluate(() => window.startGame()); await sleep(700);
}
const NOTE = { catan: 'Robber sat on the 8 all night. Kit traded ore for the last city.', qwirkle: 'Two Qwirkles for Rand, both purple.', spoons: 'Kit grabbed the last spoon twice.' };
// Test photo: drawn in the browser (2400x1800 JPEG), then an EXIF APP1 segment (Make "TestCam", Model "GPS-Leak-Model") is spliced in
// after SOI, so the suite can prove the re-encode strips it. Written to the OS temp dir; nothing binary lives in the repo.
function exifSegment() {
  const make = Buffer.from('TestCam\0', 'binary'), model = Buffer.from('GPS-Leak-Model\0', 'binary');
  const n = 2, ifd = 2 + n * 12 + 4, dataOff = 8 + ifd;
  const tiff = Buffer.alloc(dataOff + make.length + model.length);
  tiff.write('MM', 0, 'ascii'); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(8, 4);
  let o = 8; tiff.writeUInt16BE(n, o); o += 2;
  const ent = (tag, len, off) => { tiff.writeUInt16BE(tag, o); tiff.writeUInt16BE(2, o + 2); tiff.writeUInt32BE(len, o + 4); tiff.writeUInt32BE(off, o + 8); o += 12; };
  ent(0x010f, make.length, dataOff); ent(0x0110, model.length, dataOff + make.length); tiff.writeUInt32BE(0, o);
  make.copy(tiff, dataOff); model.copy(tiff, dataOff + make.length);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'binary'), tiff]);
  const seg = Buffer.alloc(4); seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([seg, body]);
}
async function makePhoto(browser) {
  const fs = require('fs'), os = require('os'), path = require('path');
  const ctx = await browser.newContext(); const P = await ctx.newPage();
  const b64 = await P.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 2400; c.height = 1800; const g = c.getContext('2d');
    const gr = g.createLinearGradient(0, 0, 2400, 1800); gr.addColorStop(0, '#2b5d8a'); gr.addColorStop(1, '#c99a3e'); g.fillStyle = gr; g.fillRect(0, 0, 2400, 1800);
    for (let i = 0; i < 420; i++) { g.fillStyle = 'hsl(' + ((i * 37) % 360) + ',60%,' + (30 + (i % 5) * 10) + '%)'; g.beginPath(); g.arc((i * 97) % 2400, (i * 53) % 1800, 20 + (i % 7) * 12, 0, 7); g.fill(); }
    const bl = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.9)); const u = new Uint8Array(await bl.arrayBuffer()); let s = ''; for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]); return btoa(s);
  });
  await ctx.close();
  const jpg = Buffer.from(b64, 'base64');
  const f = path.join(os.tmpdir(), 'tallyit_v30_photo_' + process.pid + '.jpg');
  fs.writeFileSync(f, Buffer.concat([jpg.slice(0, 2), exifSegment(), jpg.slice(2)]));
  return f;
}
module.exports = { ME, AUD, ZED, DEE, gid, iso, seed, feedSeed, init, start, NOTE, makePhoto };
