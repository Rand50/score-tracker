const assert = require('assert');
const SW = require('../seven_wonders_logic.js');
const Social = require('../social_scoring.js');
const RT = require('../v26_record_tools.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '-', e.stack.split('\n').slice(0, 3).join(' | ')); }
}

t('clear winner: higher score wins even with fewer coins', () => {
  const players = [
    { name: 'A', score: 40, coins: 20 },
    { name: 'B', score: 51, coins: 0 },
    { name: 'C', score: 18, coins: 30 }
  ];
  assert.deepStrictEqual(SW.swWinnerIndices(players), [1]);
  assert.deepStrictEqual(RT.describeRecord({ type: '7wonders', players }).winnerNames, ['B']);
  const shared = Social.buildSharedGamePayload({ type: '7wonders', players }, { id: 'u1' });
  assert.deepStrictEqual(shared.participants.map((p) => [p.display_name, p.is_winner]), [['A', false], ['B', true], ['C', false]]);
  shared.participants.forEach((p) => assert.strictEqual(typeof p.is_winner, 'boolean'));
});

t('score tie broken by coins: only the coin leader wins', () => {
  const players = [
    { name: 'Rand', score: 54, meta: { coins: 14, tiebreakCoins: 14 } },
    { name: 'Audrey', score: 54, meta: { coins: 11, tiebreakCoins: 11 } },
    { name: 'Scripps', score: 19, meta: { coins: 6 } }
  ];
  assert.deepStrictEqual(SW.swWinnerIndices(players), [0]);
  const described = RT.describeRecord({ type: '7wonders', players });
  assert.deepStrictEqual(described.winnerNames, ['Rand']);
  assert.deepStrictEqual(described.players.map((p) => p.isWinner), [true, false, false]);
  const shared = Social.buildSharedGamePayload({ type: '7wonders', players }, { id: 'u1' });
  assert.deepStrictEqual(shared.winner_names, ['Rand']);
  assert.deepStrictEqual(shared.participants.map((p) => p.is_winner), [true, false, false]);
  shared.participants.forEach((p) => assert.strictEqual(typeof p.is_winner, 'boolean'));
});

t('tie on both score and coins: both players share the win', () => {
  const players = [
    { name: 'A', score: 30, tiebreakCoins: 8 },
    { name: 'B', score: 30, tiebreakCoins: 8 },
    { name: 'C', score: 12, tiebreakCoins: 20 }
  ];
  assert.deepStrictEqual(SW.swWinnerIndices(players), [0, 1]);
  const d = RT.describeRecord({ type: '7wonders', players });
  assert.deepStrictEqual(d.winnerNames, ['A', 'B']);
  assert.deepStrictEqual(d.players.map((p) => p.isWinner), [true, true, false]);
});

t('three-way score tie with a coin split: only the coin leaders win', () => {
  const players = [
    { name: 'A', score: 22, meta: { coins: 4 } },
    { name: 'B', score: 22, meta: { tiebreakCoins: 9 } },
    { name: 'C', score: 22, meta: { coins: 9 } }
  ];
  assert.deepStrictEqual(SW.swWinnerIndices(players), [1, 2]);
  const d = RT.describeRecord({ type: '7wonders', players });
  assert.deepStrictEqual(d.winnerNames, ['B', 'C']);
  assert.deepStrictEqual(d.players.map((p) => [p.name, p.isWinner]), [['A', false], ['B', true], ['C', true]]);
  const ledger = (name, military, treasury, wonder) => ({
    name,
    scores: { military, treasury, wonder, civilian: 0, commercial: 0, guilds: 0 },
    science: { tablets: 0, compasses: 0, gears: 0, wilds: 0 }
  });
  // 10 + floor(coins/3) + wonder. A 4 coins → 22 VP; B and C 9 coins → 22 VP.
  const board = RT.describeRecord({ type: '7wonders', players: [
    ledger('A', 10, 4, 11), ledger('B', 10, 9, 9), ledger('C', 10, 9, 9)
  ] });
  assert.deepStrictEqual(board.totals, [22, 22, 22]);
  assert.deepStrictEqual(board.winnerNames, ['B', 'C']);
});

t('missing coins: official rule shares; a read keeps stored flags', () => {
  const players = [
    { name: 'A', score: 15, isWinner: true, is_winner: true },
    { name: 'B', score: 15, isWinner: false, is_winner: false },
    { name: 'C', score: 4 }
  ];
  assert.doesNotThrow(() => SW.swWinnerIndices(players));
  assert.deepStrictEqual(SW.swWinnerIndices(players), [0, 1]);
  assert.deepStrictEqual(SW.swWinnerIndices([
    { name: 'A', score: 10, coins: 'lots' },
    { name: 'B', score: 10, coins: null }
  ]), [0, 1]);
  assert.strictEqual(SW.swTopTieCoinsComplete(players), false);
  assert.deepStrictEqual(Social.computeWinnersForGame({ type: '7wonders', players }).winnerNames, ['A', 'B']);
  const saved = Social.buildSharedGamePayload({ type: '7wonders', players }, { id: 'u1' });
  assert.deepStrictEqual(saved.winner_names, ['A', 'B']);
  assert.deepStrictEqual(saved.participants.map((p) => p.is_winner), [true, true, false]);
  const d = RT.describeRecord({ type: '7wonders', winner: 'A', players });
  assert.strictEqual(d.winner, 'A');
  assert.deepStrictEqual(d.players.map((p) => p.isWinner), [true, false, false]);
  const partial = RT.describeRecord({ type: '7wonders', winner: 'A', players: [
    { name: 'A', score: 10, coins: 8, is_winner: true, isWinner: true },
    { name: 'B', score: 10, is_winner: false, isWinner: false }
  ] });
  assert.strictEqual(partial.winner, 'A');
  assert.deepStrictEqual(partial.players.map((p) => p.isWinner), [true, false]);
});

t('record recompute writes is_winner from score then coins on every row', () => {
  const rec = {
    type: '7wonders',
    id: 'g-sw',
    winner: 'Rand, Audrey',
    players: [
      { name: 'Rand', score: 54, isWinner: true, meta: { tiebreakCoins: 14 } },
      { name: 'Audrey', score: 54, isWinner: true, meta: { tiebreakCoins: 11 } },
      { name: 'Scripps', score: 19, isWinner: false, meta: { coins: 6 } }
    ],
    participants: [
      { display_name: 'Rand', user_id: 'u1', score: 54, is_winner: true },
      { display_name: 'Audrey', user_id: 'u2', score: 54, is_winner: true },
      { display_name: 'Scripps', score: 19, is_winner: false }
    ]
  };
  const out = RT.recomputeRecord(rec, {});
  assert.ok(out.ok, (out.errors || []).join());
  assert.strictEqual(out.record.winner, 'Rand');
  assert.deepStrictEqual(out.record.players.map((p) => [p.name, p.isWinner]), [['Rand', true], ['Audrey', false], ['Scripps', false]]);
  assert.deepStrictEqual(out.record.participants.map((p) => [p.display_name, p.is_winner]), [['Rand', true], ['Audrey', false], ['Scripps', false]]);
  out.record.participants.forEach((p) => assert.strictEqual(typeof p.is_winner, 'boolean'));
  const saved = RT.buildSharedEdit(rec, out.record);
  assert.deepStrictEqual(saved.participants.map((p) => [p.display_name, p.score, p.is_winner]), [
    ['Rand', 54, true], ['Audrey', 54, false], ['Scripps', 19, false]
  ]);
  saved.participants.forEach((p) => assert.strictEqual(typeof p.is_winner, 'boolean'));
  assert.strictEqual(saved.game.winner, 'Rand');
});

t('live ledger: finish payload ranks the coin leader and shares a full tie', () => {
  const game = SW.createSevenWondersGame(['A', 'B', 'C']);
  SW.swSetScore(game, 0, 'military', 10);
  SW.swSetScore(game, 0, 'treasury', 14);
  SW.swSetScore(game, 1, 'military', 11);
  SW.swSetScore(game, 1, 'treasury', 11);
  SW.swSetScore(game, 2, 'military', 3);
  const ranked = SW.swGetRankedPlayers(game);
  assert.deepStrictEqual(ranked.map((r) => [r.name, r.isWinner]), [['A', true], ['B', false], ['C', false]]);
  const fin = SW.swBuildFinishPayload(game, { id: 'u1' }).finishedGame;
  assert.strictEqual(fin.winner, 'A');
  assert.deepStrictEqual(fin.players.map((p) => p.isWinner), [true, false, false]);
  const tied = SW.createSevenWondersGame(['A', 'B']);
  SW.swSetScore(tied, 0, 'civilian', 6);
  SW.swSetScore(tied, 0, 'treasury', 5);
  SW.swSetScore(tied, 1, 'civilian', 6);
  SW.swSetScore(tied, 1, 'treasury', 5);
  assert.deepStrictEqual(SW.swGetRankedPlayers(tied).map((r) => r.isWinner), [true, true]);
});

const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadNormalizeGameRow() {
  const src = fs.readFileSync(path.join(__dirname, '../social_auth.js'), 'utf8');
  const window = { SevenWondersLogic: SW };
  vm.runInNewContext(src, { window, console });
  if (typeof window.SocialAPI.normalizeGameRow !== 'function') throw new Error('normalizeGameRow is not the production export');
  return window.SocialAPI.normalizeGameRow;
}
const normalizeGameRow = loadNormalizeGameRow();
const nat = (list, fn) => Array.from(list, fn || ((x) => x));

function swp(name, score, coins) {
  return { name, score, coins, tiebreakCoins: coins, meta: { coins, tiebreakCoins: coins } };
}
function alexRow(payloadPlayers, parts, winner) {
  return {
    id: 'g-alex',
    game_type: '7wonders',
    winner,
    payload: { type: '7wonders', players: payloadPlayers },
    game_participants: parts
  };
}
function lbWins(games, name) {
  const lb = Social.computeGroupLeaderboard(games, []);
  const row = lb.find((r) => r.name === name);
  return row ? row.wins : 0;
}

t('dupNames: seat order keeps each Alex\'s coins; 9 coins wins', () => {
  const norm = normalizeGameRow(alexRow(
    [swp('Alex', 53, 3), swp('Alex', 51, 9)],
    [
      { display_name: 'Alex', score: 54, is_winner: false, seat_order: 0 },
      { display_name: 'Alex', score: 54, is_winner: true, seat_order: 1 }
    ],
    'Alex'
  ));
  assert.deepStrictEqual(nat(norm.players, (p) => p.coins), [3, 9]);
  assert.deepStrictEqual(nat(norm.players, (p) => p.is_winner), [false, true]);
  assert.strictEqual(norm.winner, 'Alex');
  const d = RT.describeRecord(norm);
  assert.deepStrictEqual(nat(d.players, (p) => p.isWinner), [false, true]);
  assert.deepStrictEqual(nat(d.players, (p) => p.coins), [3, 9]);
  const merged = Social.mergePersonalHistory([], [norm], null);
  assert.strictEqual(merged[0].winner, 'Alex');
  assert.deepStrictEqual(nat(merged[0].players, (p) => p.isWinner), [false, true]);
  assert.deepStrictEqual(nat(merged[0].players, (p) => p.coins), [3, 9]);
  assert.strictEqual(lbWins([norm], 'Alex'), 1);
});

t('dupNames_reversed: first seat\'s 9 coins is the only winner', () => {
  const norm = normalizeGameRow(alexRow(
    [swp('Alex', 51, 9), swp('Alex', 53, 3)],
    [
      { display_name: 'Alex', score: 54, is_winner: true, seat_order: 0 },
      { display_name: 'Alex', score: 54, is_winner: false, seat_order: 1 }
    ],
    'Alex'
  ));
  assert.deepStrictEqual(nat(norm.players, (p) => p.coins), [9, 3]);
  assert.deepStrictEqual(nat(norm.players, (p) => p.is_winner), [true, false]);
  assert.deepStrictEqual(nat(RT.describeRecord(norm).players, (p) => p.isWinner), [true, false]);
  const merged = Social.mergePersonalHistory([], [norm], null);
  assert.deepStrictEqual(nat(merged[0].players, (p) => [p.coins, p.isWinner]), [[9, true], [3, false]]);
  assert.strictEqual(lbWins([norm], 'Alex'), 1);
});

t('dupNames stored flag on the 3-coin seat still yields the 9-coin seat', () => {
  const norm = normalizeGameRow(alexRow(
    [swp('Alex', 53, 3), swp('Alex', 51, 9)],
    [
      { display_name: 'Alex', score: 54, is_winner: true, seat_order: 0 },
      { display_name: 'Alex', score: 54, is_winner: false, seat_order: 1 }
    ],
    'Alex'
  ));
  assert.deepStrictEqual(nat(norm.players, (p) => [p.coins, p.is_winner]), [[3, false], [9, true]]);
});

t('distinct names: Rand 7 coins beats Audrey 5 on a 54-54', () => {
  const norm = normalizeGameRow({
    id: 'g-ra',
    game_type: '7wonders',
    winner: 'Audrey',
    payload: { players: [swp('Rand', 40, 7), swp('Audrey', 40, 5)] },
    game_participants: [
      { display_name: 'Rand', score: 54, is_winner: false, seat_order: 0, user_id: 'u-rand' },
      { display_name: 'Audrey', score: 54, is_winner: true, seat_order: 1, user_id: 'u-aud' }
    ]
  });
  assert.deepStrictEqual(nat(norm.players, (p) => [p.name, p.coins, p.is_winner]), [['Rand', 7, true], ['Audrey', 5, false]]);
  assert.strictEqual(norm.winner, 'Rand');
  assert.strictEqual(RT.describeRecord(norm).winner, 'Rand');
  const merged = Social.mergePersonalHistory([], [norm], 'u-rand');
  assert.strictEqual(merged[0].winner, 'Rand');
  assert.deepStrictEqual(nat(merged[0].players, (p) => p.isWinner), [true, false]);
});

t('seat_order sort aligns payload index even when participants arrive unsorted', () => {
  const norm = normalizeGameRow(alexRow(
    [swp('Alex', 53, 3), swp('Alex', 51, 9)],
    [
      { display_name: 'Alex', score: 54, is_winner: true, seat_order: 1 },
      { display_name: 'Alex', score: 54, is_winner: false, seat_order: 0 }
    ],
    'Alex'
  ));
  assert.deepStrictEqual(nat(norm.players, (p) => p.coins), [3, 9]);
  assert.deepStrictEqual(nat(norm.players, (p) => p.is_winner), [false, true]);
});

t('names at the seat index differ: unused name match, each payload player once', () => {
  const norm = normalizeGameRow({
    id: 'g-swap',
    game_type: '7wonders',
    winner: 'Bob',
    payload: { players: [swp('Bob', 10, 4), swp('Alex', 10, 9)] },
    game_participants: [
      { display_name: 'Alex', score: 54, is_winner: false, seat_order: 0 },
      { display_name: 'Bob', score: 54, is_winner: true, seat_order: 1 }
    ]
  });
  assert.deepStrictEqual(nat(norm.players, (p) => [p.name, p.coins, p.is_winner]), [['Alex', 9, true], ['Bob', 4, false]]);
  assert.strictEqual(norm.winner, 'Alex');
});

t('read: stored Audrey with no coins stays Audrey on normalize, detail, and History', () => {
  const norm = normalizeGameRow({
    id: 'g-old',
    game_type: '7wonders',
    winner: 'Audrey',
    payload: { players: [{ name: 'Rand', score: 54 }, { name: 'Audrey', score: 54 }] },
    game_participants: [
      { display_name: 'Rand', score: 54, is_winner: false, seat_order: 0, user_id: 'u-rand' },
      { display_name: 'Audrey', score: 54, is_winner: true, seat_order: 1 }
    ]
  });
  assert.strictEqual(norm.winner, 'Audrey');
  assert.deepStrictEqual(nat(norm.players, (p) => p.is_winner), [false, true]);
  const detail = RT.describeRecord({
    type: '7wonders',
    winner: 'Audrey',
    players: [
      { name: 'Rand', score: 54, is_winner: false, isWinner: false },
      { name: 'Audrey', score: 54, is_winner: true, isWinner: true }
    ]
  });
  assert.strictEqual(detail.winner, 'Audrey');
  assert.deepStrictEqual(detail.winnerNames, ['Audrey']);
  assert.deepStrictEqual(detail.players.map((p) => p.isWinner), [false, true]);
  const merged = Social.mergePersonalHistory([{
    id: 'g-old',
    game_type: '7wonders',
    winner: 'Audrey',
    played_at: '2026-11-20T00:00:00Z',
    created_by: 'u-rand',
    participants: [
      { display_name: 'Rand', user_id: 'u-rand', score: 54, is_winner: false },
      { display_name: 'Audrey', score: 54, is_winner: true }
    ]
  }], [], 'u-rand');
  assert.strictEqual(merged[0].winner, 'Audrey');
  assert.deepStrictEqual(merged[0].winnerNames, ['Audrey']);
  assert.deepStrictEqual(merged[0].players.map((p) => p.isWinner), [false, true]);
  assert.strictEqual(lbWins(merged, 'Audrey'), 1);
  assert.strictEqual(lbWins(merged, 'Rand'), 0);
});

t('read: one missing coin keeps a stored single winner and a stored shared win', () => {
  const single = RT.describeRecord({
    type: '7wonders',
    winner: 'Rand',
    players: [
      { name: 'Rand', score: 54, coins: 7, is_winner: true, isWinner: true },
      { name: 'Audrey', score: 54, is_winner: false, isWinner: false }
    ]
  });
  assert.strictEqual(single.winner, 'Rand');
  assert.deepStrictEqual(single.players.map((p) => p.isWinner), [true, false]);
  const sharedWin = RT.describeRecord({
    type: '7wonders',
    winner: 'Rand, Audrey',
    players: [
      { name: 'Rand', score: 54, is_winner: true, isWinner: true },
      { name: 'Audrey', score: 54, coins: 5, is_winner: true, isWinner: true }
    ]
  });
  assert.strictEqual(sharedWin.winner, 'Rand, Audrey');
  assert.deepStrictEqual(sharedWin.players.map((p) => p.isWinner), [true, true]);
});

t('edit: no coin change keeps stored Audrey; a unique new score crowns that player', () => {
  const rec = {
    type: '7wonders',
    winner: 'Audrey',
    players: [
      { name: 'Rand', score: 54, is_winner: false, isWinner: false },
      { name: 'Audrey', score: 54, is_winner: true, isWinner: true }
    ]
  };
  const same = RT.recomputeRecord(rec, {});
  assert.strictEqual(same.record.winner, 'Audrey');
  assert.deepStrictEqual(same.record.players.map((p) => p.isWinner), [false, true]);
  const raised = RT.recomputeRecord(rec, { players: [{ index: 0, score: 60 }] });
  assert.strictEqual(raised.record.winner, 'Rand');
  assert.deepStrictEqual(raised.record.players.map((p) => p.isWinner), [true, false]);
  const stillTied = RT.recomputeRecord({
    type: '7wonders',
    winner: 'Audrey',
    players: [
      { name: 'Rand', score: 40, is_winner: false, isWinner: false },
      { name: 'Audrey', score: 54, is_winner: true, isWinner: true }
    ]
  }, { players: [{ index: 0, score: 54 }] });
  assert.strictEqual(stillTied.record.winner, 'Audrey');
  assert.deepStrictEqual(stillTied.record.players.map((p) => p.isWinner), [false, true]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
