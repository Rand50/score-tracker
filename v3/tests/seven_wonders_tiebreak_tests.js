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

t('missing coins: score tie is a shared win and does not throw', () => {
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
  const d = RT.describeRecord({ type: '7wonders', players });
  assert.deepStrictEqual(d.winnerNames, ['A', 'B']);
  assert.deepStrictEqual(Social.computeWinnersForGame({ type: '7wonders', players }).winnerNames, ['A', 'B']);
  // one tied player has no coin count: do not treat the gap as zero coins
  const partial = RT.describeRecord({ type: '7wonders', players: [
    { name: 'A', score: 10, coins: 8 },
    { name: 'B', score: 10 }
  ] });
  assert.deepStrictEqual(partial.winnerNames, ['A', 'B']);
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
