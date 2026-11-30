const assert = require('assert');
const RT = require('../v26_record_tools.js');
const Hearts = require('../hearts_scoring.js');
const OhHell = require('../ohhell_scoring.js');
const Spoons = require('../spoons_scoring.js');
const Qw = require('../qwirkle_scoring.js');
const Social = require('../social_scoring.js');
let pass = 0, fail = 0;
function t(name, fn) { try { fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '-', e.stack.split('\n').slice(0, 2).join(' | ')); } }
const r = (deltas, extra) => ({ ts: 't', by: null, mode: 'pad', deltas, ...(extra || {}) });

t('generic (flip7) describe rounds + reset handling', () => {
  const rec = { type: 'flip7', players: [{ name: 'Rand', score: 30 }, { name: 'Audrey', score: 12 }],
    rounds: [r([50, 10]), r([0, 0], { mode: 'reset' }), r([30, 12])] };
  const d = RT.describeRecord(rec);
  assert.strictEqual(d.mode, 'rounds'); assert.strictEqual(d.rounds.length, 3);
  assert.deepStrictEqual(d.rounds[1].deltas, [-50, -10]); assert.deepStrictEqual(d.rounds[2].running, [30, 12]);
  assert.strictEqual(d.rounds[1].label, 'Scores reset'); assert.deepStrictEqual(d.winnerNames, ['Rand']); assert.deepStrictEqual(d.notes, []);
});
t('generic edit round -> scores, winner, placements, prev rebuilt', () => {
  const rec = { type: 'carcassonne', players: [{ name: 'A', score: 20 }, { name: 'B', score: 15 }, { name: 'C', score: 5 }],
    rounds: [r([10, 10, 5]), r([10, 5, 0])], winner: 'A' };
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 1, deltas: [0, 20, 0] }] });
  assert.ok(out.ok, out.errors.join());
  assert.deepStrictEqual(out.record.players.map((p) => [p.score, p.place, p.isWinner]), [[10, 2, false], [30, 1, true], [5, 3, false]]);
  assert.strictEqual(out.record.winner, 'B'); assert.deepStrictEqual(out.record.rounds[1].prev, [10, 10, 5]);
  assert.strictEqual(rec.players[0].score, 20, 'input untouched'); assert.strictEqual(out.record.meta.edited.count, 1);
});
t('ties share a place; delete/add rounds', () => {
  const rec = { type: 'other', players: [{ name: 'A', score: 5 }, { name: 'B', score: 3 }, { name: 'C', score: 1 }], rounds: [r([5, 3, 1])] };
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, delete: true }], addRounds: [{ deltas: [4, 4, 2] }] });
  assert.deepStrictEqual(out.record.players.map((p) => p.place), [1, 1, 3]); assert.strictEqual(out.record.winner, 'A, B');
});
t('legacy final-only record: describe falls back, score edit works', () => {
  const rec = { type: 'catan', players: ['x'].length && [{ name: 'Rand', score: 10 }, { name: 'Zach', score: 8 }] };
  const d = RT.describeRecord(rec);
  assert.strictEqual(d.mode, 'final_only'); assert.ok(/final scores only/.test(d.notes[0])); assert.deepStrictEqual(d.totals, [10, 8]);
  const out = RT.recomputeRecord(rec, { players: [{ index: 1, score: 11 }] });
  assert.strictEqual(out.record.winner, 'Zach');
  const bad = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [1, 1] }] });
  assert.ok(!bad.ok && /no round data/.test(bad.errors[0]));
});
t('partial/garbage rounds treated as final-only', () => {
  const rec = { type: 'flip7', players: [{ name: 'A', score: 9 }, { name: 'B', score: 4 }], rounds: [{ foo: 1 }, r([1, 2])] };
  const d = RT.describeRecord(rec); assert.strictEqual(d.mode, 'final_only'); assert.ok(/incomplete/.test(d.notes[0]));
});
t('score edit on a game with rounds adds correction round', () => {
  const rec = { type: 'flip7', players: [{ name: 'A', score: 10 }, { name: 'B', score: 20 }], rounds: [r([10, 20])] };
  const out = RT.recomputeRecord(rec, { players: [{ index: 0, score: 25 }] });
  assert.strictEqual(out.record.rounds.length, 2); assert.strictEqual(out.record.rounds[1].mode, 'edit_adjustment');
  assert.strictEqual(out.record.players[0].score, 25); assert.strictEqual(out.record.winner, 'A'); assert.ok(out.warnings.length);
  assert.strictEqual(RT.describeRecord(out.record).rounds[1].label, 'Score correction');
});
t('hearts: low wins, describe hands, entry edit replays module (moon shot)', () => {
  let st = Hearts.initState(['A', 'B', 'C', 'D']);
  Hearts.scoreHand(st, [{ hearts: 13, queenOfSpades: true }, { hearts: 0 }, { hearts: 0 }, { hearts: 0 }]);
  Hearts.scoreHand(st, [{ hearts: 5 }, { hearts: 8, queenOfSpades: true }, { hearts: 0 }, { hearts: 0 }]);
  const rec = { type: 'hearts', players: st.players.map((p) => ({ name: p.name, score: p.score })), rounds: st.rounds };
  const d = RT.describeRecord(rec);
  assert.ok(d.lowWins); assert.ok(/^Hand 1/.test(d.rounds[0].label)); assert.ok(d.rounds[0].detail.entries);
  const before = rec.players.map((p) => p.score);
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 1, entries: [{ hearts: 0 }, { hearts: 13, queenOfSpades: true }, { hearts: 0 }, { hearts: 0 }] }] });
  assert.ok(out.ok, out.errors.join());
  assert.notDeepStrictEqual(out.record.players.map((p) => p.score), before);
  const min = Math.min(...out.record.players.map((p) => p.score));
  assert.ok(out.record.players.filter((p) => p.isWinner).every((p) => p.score === min));
  assert.strictEqual(out.record.players[1].moonShots, 1);
});
t('oh hell: replay bid/tricks edit through module', () => {
  const st = OhHell.initState(['A', 'B', 'C']);
  const res1 = OhHell.scoreRound(st, [{ bid: 1, tricksWon: 1 }, { bid: 0, tricksWon: 0 }, { bid: 1, tricksWon: 0 }], { enforceScrewTheDealer: false, cardsDealt: 1 });
  assert.ok(res1.ok !== false, res1.error);
  const rec = { type: 'ohhell', players: st.players.map((p) => ({ name: p.name, score: p.score })), rounds: st.rounds };
  const d = RT.describeRecord(rec); assert.ok(/^Round 1 \(\d+ cards/.test(d.rounds[0].label), d.rounds[0].label);
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, entries: [{ bid: 1, tricksWon: 0 }, { bid: 0, tricksWon: 0 }, { bid: 1, tricksWon: 1 }] }] });
  assert.ok(out.ok, out.errors.join()); assert.strictEqual(out.record.winner.includes('C'), true);
  assert.ok(out.record.players[2].score > out.record.players[0].score);
});
t('spoons: describe eliminations + edit order', () => {
  let s = Spoons.initState(['A', 'B', 'C']); s = Spoons.eliminate(s, 'C'); s = Spoons.eliminate(s, 'A');
  const rec = Spoons.toGameRecord(s);
  const d = RT.describeRecord(rec);
  assert.strictEqual(d.mode, 'eliminations'); assert.deepStrictEqual(d.placements.map((p) => p.names[0]), ['B', 'A', 'C']);
  const out = RT.recomputeRecord(rec, { eliminationOrder: ['B', 'C'] });
  assert.ok(out.ok, out.errors.join()); assert.strictEqual(out.record.winner, 'A');
  assert.deepStrictEqual(out.record.players.map((p) => p.place), [1, 3, 2]); assert.deepStrictEqual(out.record.players.map((p) => p.score), [2, 0, 1]);
  assert.ok(!RT.recomputeRecord(rec, { eliminationOrder: ['A', 'B', 'C'] }).ok);
  assert.ok(!RT.recomputeRecord(rec, { players: [{ index: 0, score: 9 }] }).ok);
});
t('7 wonders: categories, coin tiebreak, category edit', () => {
  const pl = (name, scores) => ({ name, scores, science: { tablets: 0, compasses: 0, gears: 0, wilds: 0 } });
  const rec = { type: '7wonders', expansions: {}, players: [pl('A', { military: 10, treasury: 9, wonder: 5 }), pl('B', { military: 10, treasury: 6, wonder: 6 })] };
  const d = RT.describeRecord(rec);
  assert.strictEqual(d.mode, 'categories'); assert.deepStrictEqual(d.totals, [18, 18]); assert.deepStrictEqual(d.winnerNames, ['A']);
  const out = RT.recomputeRecord(rec, { categories: [{ index: 1, key: 'wonder', value: 10 }] });
  assert.strictEqual(out.record.players[1].score, 22); assert.strictEqual(out.record.winner, 'B');
});
t('catan: breakdown categories + edit adds correction round', () => {
  const rec = { type: 'catan', players: [{ name: 'A', score: 4, breakdown: { settlements: 2, cities: 1 } }, { name: 'B', score: 3, breakdown: { settlements: 3 } }],
    rounds: [r([4, 3])] };
  const d = RT.describeRecord(rec); assert.ok(d.categories && d.categories[1].key === 'cities');
  const out = RT.recomputeRecord(rec, { categories: [{ index: 1, key: 'longestRoad', value: 1 }, { index: 1, key: 'cities', value: 1 }] });
  assert.ok(out.ok, out.errors.join()); assert.strictEqual(out.record.players[1].score, 7); assert.strictEqual(out.record.winner, 'B');
  assert.ok(!RT.recomputeRecord(rec, { categories: [{ index: 0, key: 'longestRoad', value: 1 }, { index: 1, key: 'longestRoad', value: 1 }] }).ok);
});
t('qwirkle: module-style rounds and engine rounds both describe', () => {
  let s = Qw.initState(['A', 'B']); Qw.scoreTurn(s, 0, 12, { qwirkles: 1 }); Qw.scoreTurn(s, 1, 5);
  const rec = Qw.toGameRecord(s);
  const d = RT.describeRecord(rec);
  assert.strictEqual(d.mode, 'rounds'); assert.deepStrictEqual(d.totals.slice(), rec.players.map((p) => p.score));
  assert.ok(/Turn 1 \(A\)/.test(d.rounds[0].label));
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 1, deltas: [0, 30] }] });
  assert.strictEqual(out.record.winner, 'B');
});
t('rummikub low by scoring mode; nertz teams credit members', () => {
  const rk = { type: 'rummikub', rkScoringMode: 'points_up', low: true, players: [{ name: 'A', score: 10 }, { name: 'B', score: 4 }], rounds: [r([10, 4])] };
  assert.strictEqual(RT.describeRecord(rk).winner, 'B');
  const nz = { type: 'nertz', meta: { mode: 'teams' }, players: [
    { name: 'Team 1', score: 0, members: [{ name: 'Rand', userId: 'u1' }, { name: 'Audrey', userId: null }] },
    { name: 'Team 2', score: 0, members: [{ name: 'Zach', userId: 'u3' }, { name: 'Kim' }] }],
    rounds: [r([10, 5], { detail: { entries: [{ idx: 0, name: 'Team 1', delta: 10, net: 10 }, { idx: 1, name: 'Team 2', delta: 5, net: 5 }] } })],
    participants: [{ name: 'Rand', user_id: 'u1', score: 10 }, { name: 'Audrey', score: 10 }, { name: 'Zach', user_id: 'u3', score: 5 }, { name: 'Kim', score: 5 }] };
  const out = RT.recomputeRecord(nz, { rounds: [{ index: 0, deltas: [3, 9] }] });
  assert.strictEqual(out.record.winner, 'Team 2'); assert.strictEqual(out.record.rounds[0].detail.entries[1].delta, 9);
  assert.deepStrictEqual(out.record.participants.map((p) => [p.score, p.is_winner]), [[3, false], [3, false], [9, true], [9, true]]);
  const sh = RT.buildSharedEdit(nz, out.record);
  assert.strictEqual(sh.participants.length, 4); assert.ok(sh.participants[2].is_winner); assert.ok(sh.winnerChanged);
  const lb = Social.computeGroupLeaderboard([out.record], [], { gameType: 'nertz' });
  const rows = Array.isArray(lb) ? lb : (lb.rows || lb.leaderboard || []);
  assert.ok(rows.some((x) => /zach/i.test(x.name || x.display_name || '') && x.wins === 1));
});
t('renames: guests ok and propagate; linked accounts refused; duplicates refused', () => {
  const rec = { type: 'flip7', players: [{ name: 'Audry', score: 5 }, { name: 'Rand', userId: 'u1', score: 3 }], rounds: [r([5, 3], { detail: { entries: [{ idx: 0, name: 'Audry' }] } })] };
  const ok = RT.recomputeRecord(rec, { players: [{ index: 0, name: 'Audrey' }] });
  assert.strictEqual(ok.record.winner, 'Audrey'); assert.strictEqual(ok.record.rounds[0].detail.entries[0].name, 'Audrey');
  assert.ok(!RT.recomputeRecord(rec, { players: [{ index: 1, name: 'Randy' }] }).ok);
  assert.ok(!RT.recomputeRecord(rec, { players: [{ index: 0, name: 'rand' }] }).ok);
});
t('permissions: creator edits, linked player read-only, local editable', () => {
  const rec = { type: 'flip7', created_by: 'u1', players: [{ name: 'Rand', userId: 'u1', score: 1 }, { name: 'Zach', userId: 'u3', score: 0 }], rounds: [r([1, 0])] };
  assert.deepStrictEqual(RT.canEditRecord(rec, { id: 'u1' }), { canEdit: true, readOnly: false, reason: 'creator' });
  assert.deepStrictEqual(RT.canEditRecord(rec, 'u3'), { canEdit: false, readOnly: true, reason: 'linked_player' });
  assert.strictEqual(RT.canEditRecord(rec, 'u9').reason, 'not_creator');
  assert.strictEqual(RT.canEditRecord({ players: [] }, null).canEdit, true);
  const denied = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [0, 5] }] }, { user: 'u3' });
  assert.ok(!denied.ok && /creator/.test(denied.errors[0]));
  assert.ok(RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [0, 5] }] }, { user: 'u1' }).ok);
});
t('all 11 game keys describe without throwing (final-only)', () => {
  ['flip7', '7wonders', 'carcassonne', 'catan', 'ohhell', 'hearts', 'nertz', 'rummikub', 'qwirkle', 'spoons', 'other'].forEach((k) => {
    const d = RT.describeRecord({ type: k, players: [{ name: 'A', score: 3 }, { name: 'B', score: 1 }] });
    assert.strictEqual(d.gameKey, k); assert.strictEqual(d.players.length, 2);
  });
  assert.strictEqual(RT.gameKeyOf({ type: 'seven_wonders' }), '7wonders'); assert.strictEqual(RT.gameKeyOf({ type: 'custom' }), 'other');
});
t('shared row (participants) + leaderboard after edit', () => {
  const rec = { id: 'g1', type: 'flip7', created_by: 'u1', players: [{ name: 'Rand', user_id: 'u1', score: 5 }, { name: 'Zach', user_id: 'u3', score: 9 }],
    rounds: [r([5, 9])], winner: 'Zach' };
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [12, 9] }] }, { user: 'u1' });
  const sh = RT.buildSharedEdit(rec, out.record);
  assert.deepStrictEqual(sh.participants.map((p) => [p.user_id, p.score, p.is_winner]), [['u1', 12, true], ['u3', 9, false]]);
  assert.strictEqual(sh.game.winner, 'Rand'); assert.strictEqual(sh.game_id, 'g1');
  const lb = Social.computeGroupLeaderboard([out.record], [], { gameType: 'flip7' });
  const rows = Array.isArray(lb) ? lb : (lb.rows || lb.leaderboard || []);
  assert.ok(rows.some((x) => x.wins === 1 && /rand/i.test(x.name || x.display_name || '')));
});

// Deleted-account seats are locked only by deleted_at / deletedAt (2026-11-28).
// A null user id, including a guest named "Deleted player", is not a lock.
function deletedGame() {
  return {
    id: 'g-del', type: 'flip7', created_by: 'u-bob', can_edit: true, winner: 'Sam',
    players: [
      { name: 'Sam', display_name: 'Sam', user_id: null, score: 10, isWinner: true, is_winner: true, deleted_at: '2026-11-28T12:00:00Z' },
      { name: 'Bob', user_id: 'u-bob', score: 4, isWinner: false, is_winner: false }
    ],
    participants: [
      { seat_order: 3, user_id: null, display_name: 'Sam', score: 10, is_winner: true, deleted_at: '2026-11-28T12:00:00Z' },
      { seat_order: 4, user_id: 'u-bob', display_name: 'Bob', score: 4, is_winner: false }
    ],
    rounds: [r([10, 4])]
  };
}

t('isDeletedSeat is deleted_at/deletedAt only, never name or null user id', () => {
  assert.strictEqual(RT.isDeletedSeat({ name: 'Pat', user_id: 'u1', deleted_at: '2026-11-28T00:00:00Z' }), true);
  assert.strictEqual(RT.isDeletedSeat({ name: 'Pat', userId: 'u1', deletedAt: '2026-11-28T00:00:00Z' }), true);
  assert.strictEqual(RT.isDeletedSeat({ display_name: 'Deleted player', name_key: 'deleted player', user_id: null }), false);
  assert.strictEqual(RT.isDeletedSeat({ name: 'Deleted player', displayName: 'Deleted player', userId: null, deleted_at: null }), false);
  assert.strictEqual(RT.isDeletedSeat({ name: 'Audrey', user_id: null }), false);
  assert.strictEqual(RT.isDeletedSeat({ name: 'Audrey', userId: null, deletedAt: '' }), false);
  assert.strictEqual(RT.isDeletedSeat({ name: 'Sam', user_id: null, deleted_at: '   ' }), false);
  assert.strictEqual(RT.isDeletedSeat(null), false);
  assert.strictEqual(RT.isDeletedSeat(undefined), false);
});

t('guest named Deleted player is not locked', () => {
  const rec = { type: 'other', players: [
    { name: 'Deleted player', display_name: 'Deleted player', name_key: 'deleted player', user_id: null, score: 3, isWinner: false, is_winner: false },
    { name: 'Bob', user_id: 'u-bob', score: 5, isWinner: true, is_winner: true }
  ], winner: 'Bob' };
  assert.strictEqual(RT.isDeletedSeat(rec.players[0]), false);
  assert.strictEqual(RT.canEditSeat(rec, 0).canEdit, true);
  const out = RT.recomputeRecord(rec, { players: [{ index: 0, score: 9 }, { index: 0, name: 'Pat' }] });
  assert.strictEqual(out.ok, true, out.errors && out.errors.join());
  assert.strictEqual(out.record.players[0].score, 9);
  assert.strictEqual(out.record.players[0].name, 'Pat');
  const linked = RT.relinkSeat(rec, 0, { id: 'u-pat', name: 'Pat' });
  assert.strictEqual(linked.ok, true, linked.error);
  assert.strictEqual(linked.record.players[0].user_id, 'u-pat');
  assert.strictEqual(rec.players[0].user_id, null);
});

t('guest with any other name and null user id is not locked', () => {
  const rec = { type: 'other', players: [
    { name: 'Audrey', userId: null, score: 2, isWinner: false },
    { name: 'Bob', user_id: 'u-bob', score: 2, isWinner: true }
  ], winner: 'Bob' };
  assert.strictEqual(RT.isDeletedSeat(rec.players[0]), false);
  assert.strictEqual(RT.canEditSeat(rec, 0).canEdit, true);
  const out = RT.recomputeRecord(rec, { players: [{ index: 0, score: 7 }] });
  assert.strictEqual(out.ok, true, out.errors && out.errors.join());
  assert.strictEqual(out.record.players[0].score, 7);
  assert.strictEqual(out.record.winner, 'Audrey');
});

t('deleted_at seat refuses score, is_winner, and seat_order edits', () => {
  const rec = deletedGame();
  const score = RT.recomputeRecord(rec, { players: [{ index: 0, score: 1 }] });
  assert.strictEqual(score.ok, false);
  assert.strictEqual(score.error, 'seat_deleted');
  assert.ok(score.errors.length);
  assert.strictEqual(score.record.players[0].score, 10);
  assert.strictEqual(rec.players[0].score, 10);
  const win = RT.recomputeRecord(rec, { players: [{ index: 0, is_winner: false }] });
  assert.strictEqual(win.ok, false);
  assert.strictEqual(win.error, 'seat_deleted');
  assert.strictEqual(win.record.players[0].is_winner, true);
  const seat = RT.recomputeRecord(rec, { players: [{ index: 0, seat_order: 9 }] });
  assert.strictEqual(seat.ok, false);
  assert.strictEqual(seat.error, 'seat_deleted');
  const round = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [11, 4] }] });
  assert.strictEqual(round.ok, false);
  assert.strictEqual(round.error, 'seat_deleted');
  assert.strictEqual(rec.rounds[0].deltas[0], 10);
});

t('rename, reassign, and relink of a deleted seat are refused', () => {
  const rec = deletedGame();
  const rename = RT.recomputeRecord(rec, { players: [{ index: 0, name: 'Ghost' }] });
  assert.strictEqual(rename.ok, false);
  assert.strictEqual(rename.error, 'seat_deleted');
  assert.strictEqual(rename.record.players[0].name, 'Sam');
  const reassign = RT.reassignSeat(rec, 0, { id: 'u-new', name: 'New' });
  assert.strictEqual(reassign.ok, false);
  assert.strictEqual(reassign.error, 'seat_deleted');
  assert.strictEqual(rec.players[0].user_id, null);
  const relink = RT.relinkSeat(rec, 0, { userId: 'u-new', displayName: 'New' });
  assert.strictEqual(relink.ok, false);
  assert.strictEqual(relink.error, 'seat_deleted');
  const claim = RT.recomputeRecord(rec, { players: [{ index: 0, claim: { id: 'u-new', name: 'New' } }] });
  assert.strictEqual(claim.ok, false);
  assert.strictEqual(claim.error, 'seat_deleted');
  assert.strictEqual(rec.players[0].name, 'Sam');
  assert.strictEqual(rec.players[0].user_id, null);
});

t('other seats in a mixed game stay editable and the deleted result stays stored', () => {
  const rec = deletedGame();
  assert.strictEqual(RT.canEditSeat(rec, 0).canEdit, false);
  assert.strictEqual(RT.canEditSeat(rec, 0).reason, 'seat_deleted');
  assert.strictEqual(RT.canEditSeat(rec, 1).canEdit, true);
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [10, 9] }] }, { user: 'u-bob' });
  assert.strictEqual(out.ok, true, out.errors && out.errors.join());
  assert.strictEqual(out.record.players[0].score, 10);
  assert.strictEqual(out.record.players[0].is_winner, true);
  assert.strictEqual(out.record.players[0].isWinner, true);
  assert.strictEqual(out.record.players[0].name, 'Sam');
  assert.strictEqual(out.record.players[0].deleted_at, '2026-11-28T12:00:00Z');
  assert.strictEqual(out.record.players[1].score, 9);
  const sh = RT.buildSharedEdit(rec, out.record);
  assert.notStrictEqual(sh.error, 'seat_deleted');
  assert.strictEqual(sh.participants.length, 2);
  assert.ok(sh.participants.every((p) => typeof p.is_winner === 'boolean'));
  const deleted = sh.participants.find((p) => p.display_name === 'Sam');
  const bob = sh.participants.find((p) => p.display_name === 'Bob');
  assert.strictEqual(deleted.score, 10);
  assert.strictEqual(deleted.is_winner, true);
  assert.strictEqual(deleted.seat_order, 3);
  assert.strictEqual(deleted.user_id, null);
  assert.strictEqual(bob.score, 9);
  assert.strictEqual(typeof bob.is_winner, 'boolean');
});

t('winner recompute does not change a deleted seat is_winner', () => {
  const rec = deletedGame();
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [10, 15] }] }, { user: 'u-bob' });
  assert.strictEqual(out.ok, true, out.errors && out.errors.join());
  assert.strictEqual(out.record.players[0].score, 10);
  assert.strictEqual(out.record.players[0].is_winner, true);
  assert.strictEqual(out.record.players[1].score, 15);
  const sh = RT.buildSharedEdit(rec, out.record);
  assert.ok(sh.participants.every((p) => typeof p.is_winner === 'boolean'));
  assert.strictEqual(sh.participants.find((p) => p.display_name === 'Sam').is_winner, true);
  assert.strictEqual(sh.participants.find((p) => p.display_name === 'Sam').score, 10);
});

t('omitting a deleted seat is refused and the payload keeps stored score and is_winner', () => {
  const before = deletedGame();
  const dropped = RT.recomputeRecord(before, { players: [{ index: 0, delete: true }] });
  assert.strictEqual(dropped.ok, false);
  assert.strictEqual(dropped.error, 'seat_deleted');
  assert.strictEqual(dropped.record.players[0].name, 'Sam');
  assert.strictEqual(dropped.record.players[0].score, 10);
  assert.strictEqual(dropped.record.players[0].is_winner, true);
  const after = JSON.parse(JSON.stringify(before));
  after.players = after.players.filter((p) => !p.deleted_at);
  after.participants = after.participants.filter((p) => !p.deleted_at);
  after.winner = 'Bob';
  const sh = RT.buildSharedEdit(before, after);
  assert.strictEqual(sh.ok, false);
  assert.strictEqual(sh.error, 'seat_deleted');
  const row = sh.participants.find((p) => p.display_name === 'Sam');
  assert.ok(row, 'deleted participant row must still be sent');
  assert.strictEqual(row.score, 10);
  assert.strictEqual(row.is_winner, true);
  assert.strictEqual(row.seat_order, 3);
  assert.strictEqual(row.user_id, null);
  assert.ok(sh.participants.every((p) => typeof p.is_winner === 'boolean'));
  const payloadSeat = (sh.game.payload.players || []).find((p) => p.deleted_at || p.name === 'Sam');
  assert.ok(payloadSeat);
  assert.strictEqual(payloadSeat.score, 10);
  assert.strictEqual(payloadSeat.is_winner === true || payloadSeat.isWinner === true, true);
});

t('deleted member and roster entry are locked; a living roster entry is not', () => {
  const rec = {
    type: 'nertz', created_by: 'u-bob', can_edit: true, winner: 'Team 1',
    players: [
      { name: 'Team 1', score: 8, isWinner: true, members: [
        { name: 'Sam', userId: null, deleted_at: '2026-11-28T00:00:00Z' },
        { name: 'Bob', userId: 'u-bob' }
      ] },
      { name: 'Team 2', score: 3, isWinner: false, members: [{ name: 'Kim', userId: 'u-kim' }, { name: 'Ada', userId: null }] }
    ],
    nzRoster: [
      { name: 'Sam', userId: null, deleted_at: '2026-11-28T00:00:00Z' },
      { name: 'Ada', userId: null }
    ]
  };
  assert.strictEqual(RT.isDeletedSeat(rec.players[0].members[0]), true);
  assert.strictEqual(RT.isDeletedSeat(rec.nzRoster[0]), true);
  assert.strictEqual(RT.isDeletedSeat(rec.nzRoster[1]), false);
  assert.strictEqual(RT.canEditSeat(rec, { index: 0, memberIndex: 0 }).canEdit, false);
  assert.strictEqual(RT.canEditSeat(rec, { index: 1, memberIndex: 1 }).canEdit, true);
  assert.strictEqual(RT.canEditSeat(rec, rec.nzRoster[0]).canEdit, false);
  assert.strictEqual(RT.canEditSeat(rec, rec.nzRoster[1]).canEdit, true);
  const relink = RT.relinkSeat(rec, rec.nzRoster[0], { id: 'u-new', name: 'New' });
  assert.strictEqual(relink.ok, false);
  assert.strictEqual(relink.error, 'seat_deleted');
  assert.strictEqual(rec.nzRoster[0].userId, null);
  const rename = RT.recomputeRecord(rec, { players: [{ index: 0, memberIndex: 0, name: 'Ghost' }] });
  assert.strictEqual(rename.ok, false);
  assert.strictEqual(rename.error, 'seat_deleted');
});

t('can_edit false makes the whole game read-only', () => {
  const rec = deletedGame();
  rec.can_edit = false;
  rec.created_by = null;
  const perm = RT.canEditRecord(rec, { id: 'u-bob' });
  assert.strictEqual(perm.canEdit, false);
  assert.strictEqual(perm.readOnly, true);
  assert.strictEqual(perm.reason, 'read_only');
  assert.strictEqual(RT.canEditSeat(rec, 1).canEdit, false);
  assert.strictEqual(RT.canEditSeat(rec, 1).reason, 'read_only');
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [10, 9] }] }, { user: 'u-bob' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'read_only');
  assert.strictEqual(rec.players[1].score, 4);
  const local = { type: 'other', players: [{ name: 'A', score: 1 }, { name: 'B', score: 2 }] };
  assert.strictEqual(RT.canEditRecord(local, null).canEdit, true);
  assert.strictEqual(RT.recomputeRecord(local, { players: [{ index: 0, score: 5 }] }).ok, true);
});

t('fromDetail-shaped payload plus detail game locks only the deleted_at seat', () => {
  const detail = {
    id: 'g-detail',
    participants: [
      { id: 'p-del', seat_order: 0, user_id: null, display_name: 'Deleted player', name_key: 'deleted player', score: 10, is_winner: true, deleted_at: '2026-11-28T15:04:05.000Z' },
      { id: 'p-guest', seat_order: 1, user_id: null, display_name: 'Deleted player', name_key: 'deleted player', score: 4, is_winner: false, deleted_at: null }
    ]
  };
  const rec = { type: 'flip7', created_by: 'u-bob', can_edit: true, winner: 'Deleted player', players: [
    { name: 'Deleted player', score: 10, isWinner: true },
    { name: 'Deleted player', score: 4, isWinner: false }
  ]};
  const stamped = RT.stampDeletedAt(rec, detail);
  assert.strictEqual(stamped, rec);
  assert.strictEqual(RT.isDeletedSeat(rec.players[0]), true);
  assert.strictEqual(rec.players[0].deleted_at, '2026-11-28T15:04:05.000Z');
  assert.strictEqual(rec.players[0].score, 10);
  assert.strictEqual(rec.players[0].name, 'Deleted player');
  assert.strictEqual(RT.isDeletedSeat(rec.players[1]), false);
  assert.strictEqual(RT.canEditSeat(rec, 1).canEdit, true);
  assert.strictEqual(RT.canEditSeat(rec, 0).canEdit, false);
  const again = RT.stampDeletedAt(rec, detail);
  assert.strictEqual(again.players[0].score, 10);
  assert.strictEqual(again.players[1].name, 'Deleted player');
  const guestEdit = RT.recomputeRecord(rec, { players: [{ index: 1, score: 6 }] }, { user: 'u-bob' });
  assert.strictEqual(guestEdit.ok, true, guestEdit.errors && guestEdit.errors.join());
  assert.strictEqual(guestEdit.record.players[1].score, 6);
  assert.strictEqual(guestEdit.record.players[0].score, 10);
  assert.strictEqual(guestEdit.record.players[0].deleted_at, '2026-11-28T15:04:05.000Z');
  const bare = { type: 'other', created_by: 'u-bob', can_edit: true, winner: 'Deleted player', players: [
    { name: 'Deleted player', score: 10, isWinner: true, is_winner: true },
    { name: 'Bob', user_id: 'u-bob', score: 3, isWinner: false, is_winner: false }
  ]};
  const viaOpts = RT.recomputeRecord(bare, { players: [{ index: 0, score: 1 }] }, { game: {
    participants: [{ id: 'p-del', seat_order: 0, user_id: null, display_name: 'Deleted player', name_key: 'deleted player', score: 10, is_winner: true, deleted_at: '2026-11-28T15:04:05.000Z' }]
  }, user: 'u-bob' });
  assert.strictEqual(viaOpts.ok, false);
  assert.strictEqual(viaOpts.error, 'seat_deleted');
  assert.strictEqual(bare.players[0].deleted_at, '2026-11-28T15:04:05.000Z');
  assert.strictEqual(bare.players[0].score, 10);
});

t('locked winner left out of the winner string is put back', () => {
  const before = deletedGame();
  before.players[0].id = 'p-del';
  before.participants[0].id = 'p-del';
  const after = JSON.parse(JSON.stringify(before));
  after.winner = 'Bob';
  after.players[1].isWinner = true;
  after.players[1].is_winner = true;
  const sh = RT.buildSharedEdit(before, after);
  assert.ok(sh.game.winner.split(',').map((s) => s.trim()).indexOf('Sam') >= 0, sh.game.winner);
  assert.strictEqual(sh.game.payload.winner, sh.game.winner);
  const row = sh.participants.find((p) => p.id === 'p-del');
  assert.ok(row);
  assert.strictEqual(row.display_name, 'Sam');
  assert.strictEqual(row.score, 10);
  assert.strictEqual(row.is_winner, true);
  assert.strictEqual(row.seat_order, 3);
  assert.strictEqual(row.user_id, null);
  assert.strictEqual(row.deleted_at, '2026-11-28T12:00:00Z');
});

t('tying a locked winner keeps both names', () => {
  const rec = deletedGame();
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [10, 10] }] }, { user: 'u-bob' });
  assert.strictEqual(out.ok, true, out.errors && out.errors.join());
  assert.strictEqual(out.record.players[0].score, 10);
  assert.strictEqual(out.record.players[0].is_winner, true);
  assert.strictEqual(out.record.players[1].score, 10);
  assert.strictEqual(out.record.players[1].isWinner, true);
  assert.ok(out.record.winner.indexOf('Sam') >= 0 && out.record.winner.indexOf('Bob') >= 0, out.record.winner);
  const sh = RT.buildSharedEdit(rec, out.record);
  assert.ok(sh.participants.every((p) => typeof p.is_winner === 'boolean'));
  assert.ok(sh.game.winner.indexOf('Sam') >= 0 && sh.game.winner.indexOf('Bob') >= 0, sh.game.winner);
});

t('dropping every editable score below a locked non-winner is refused', () => {
  const rec = {
    id: 'g-low', type: 'flip7', created_by: 'u-bob', can_edit: true, winner: 'Bob',
    players: [
      { name: 'Sam', user_id: null, score: 3, isWinner: false, is_winner: false, deleted_at: '2026-11-28T12:00:00Z' },
      { name: 'Bob', user_id: 'u-bob', score: 10, isWinner: true, is_winner: true }
    ],
    rounds: [r([3, 10])]
  };
  const out = RT.recomputeRecord(rec, { rounds: [{ index: 0, deltas: [3, 1] }] }, { user: 'u-bob' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'seat_deleted');
  assert.ok(/result/.test(out.errors[0]));
  assert.strictEqual(out.record.players[0].score, 3);
  assert.strictEqual(out.record.players[0].is_winner, false);
  assert.strictEqual(out.record.players[1].score, 10);
  assert.strictEqual(rec.players[1].score, 10);
});

t('omitting a locked seat still emits the stored participant unchanged', () => {
  const before = deletedGame();
  before.players[0].id = 'p-del';
  before.participants[0].id = 'p-del';
  const after = JSON.parse(JSON.stringify(before));
  after.players = after.players.filter((p) => !p.deleted_at);
  after.participants = [];
  after.winner = 'Bob';
  const sh = RT.buildSharedEdit(before, after);
  assert.strictEqual(sh.ok, false);
  assert.strictEqual(sh.error, 'seat_deleted');
  const row = sh.participants.find((p) => p.id === 'p-del');
  assert.deepStrictEqual(
    { id: row.id, seat_order: row.seat_order, user_id: row.user_id, display_name: row.display_name, score: row.score, is_winner: row.is_winner, deleted_at: row.deleted_at },
    { id: 'p-del', seat_order: 3, user_id: null, display_name: 'Sam', score: 10, is_winner: true, deleted_at: '2026-11-28T12:00:00Z' }
  );
  assert.ok(sh.game.winner.split(',').map((s) => s.trim()).indexOf('Sam') >= 0, sh.game.winner);
});

t('server seat_deleted restores the stored seat and surfaces the same error', () => {
  const stored = deletedGame();
  const edited = JSON.parse(JSON.stringify(stored));
  edited.players[0].score = 1;
  edited.players[0].name = 'Ghost';
  edited.winner = 'Bob';
  const out = RT.applyServerLock(stored, { ok: false, error: 'seat_deleted', message: 'This seat belongs to a deleted account and cannot be changed.', participant_id: 'p-del' });
  assert.strictEqual(out.ok, false);
  assert.strictEqual(out.error, 'seat_deleted');
  assert.strictEqual(out.participant_id, 'p-del');
  assert.strictEqual(out.record.players[0].score, 10);
  assert.strictEqual(out.record.players[0].name, 'Sam');
  assert.strictEqual(out.record.players[0].is_winner, true);
  assert.strictEqual(edited.players[0].score, 1);
  const byCode = RT.applyServerLock(stored, { ok: false, code: 'seat_deleted' });
  assert.strictEqual(byCode.ok, false);
  assert.strictEqual(byCode.error, 'seat_deleted');
  assert.strictEqual(byCode.record.players[0].score, 10);
  const fine = RT.applyServerLock(stored, { ok: true, game: {} });
  assert.strictEqual(fine.ok, true);
  assert.strictEqual(fine.locked, false);
  assert.strictEqual(fine.record, stored);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
