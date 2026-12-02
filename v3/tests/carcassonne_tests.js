/* Run: node v3/tests/carcassonne_tests.js   (plain node, no deps) */
const assert = require('assert');
const CL = require('../carcassonne_logic.js');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('PASS', name); }
  catch (e) { fail++; console.log('FAIL', name, '-', e.message); }
}

function scores(g) { return CL.carcScores(g); }

t('window names: carcUndo(game) and carcCanUndo(game)', () => {
  assert.strictEqual(typeof global.carcUndo, 'function');
  assert.strictEqual(typeof global.carcCanUndo, 'function');
  assert.strictEqual(global.carcUndo, CL.carcUndo);
  assert.strictEqual(global.carcCanUndo, CL.carcCanUndo);
  const g = CL.carcNewGame(['Ann', 'Bo']);
  assert.strictEqual(global.carcCanUndo(g), false);
  assert.strictEqual(global.carcUndo(g).ok, false);
});

t('score several features, then undo one at a time back to the empty start', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  assert.deepStrictEqual(scores(g), [0, 0]);
  assert.strictEqual(CL.carcCanUndo(g), false);

  const city = CL.carcScoreFeature(g, 0, 'city', 4);
  assert.strictEqual(city.ok, true);
  assert.strictEqual(city.entry.feature, 'city');
  assert.strictEqual(city.entry.kind, 'feature');
  assert.deepStrictEqual(scores(g), [4, 0]);

  CL.carcScoreFeature(g, 1, 'road', 3);
  CL.carcScoreFeature(g, 'Ann', 'cloister', 9);
  CL.carcScoreFeature(g, 'Bo', 'monastery', 1); // alias of cloister
  CL.carcScoreFeature(g, 0, 'field', 6);
  assert.deepStrictEqual(scores(g), [19, 4]);
  assert.strictEqual(g.carcLog.map((e) => e.feature).join(','), 'city,road,cloister,cloister,field');
  assert.strictEqual(CL.carcCanUndo(g), true);

  const steps = [];
  while (CL.carcCanUndo(g)) {
    const r = CL.carcUndo(g);
    assert.strictEqual(r.ok, true);
    steps.push(r.scores.slice());
  }
  assert.deepStrictEqual(steps, [[13, 4], [13, 3], [4, 3], [4, 0], [0, 0]]);
  assert.deepStrictEqual(scores(g), [0, 0]);
  assert.strictEqual(CL.carcCanUndo(g), false);
  assert.strictEqual(g.undoStack.length, 0);
  assert.strictEqual(g.carcLog.length, 0);
});

t('canUndo is false at empty, and further undos do not move scores', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  assert.strictEqual(CL.carcCanUndo(g), false);
  const r = CL.carcUndo(g);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.remaining, 0);
  assert.deepStrictEqual(r.scores, [0, 0]);
  CL.carcScoreFeature(g, 0, 'city', 8);
  CL.carcUndo(g);
  assert.strictEqual(CL.carcCanUndo(g), false);
  assert.deepStrictEqual(scores(g), [0, 0]);
  CL.carcUndo(g);
  CL.carcUndo(g);
  assert.deepStrictEqual(scores(g), [0, 0]);
  assert.strictEqual(g.players[0].score >= 0 && g.players[1].score >= 0, true);
});

t('undo after final scoring restores the exact totals from before that entry', () => {
  const g = CL.carcNewGame(['Ann', 'Bo', 'Cy']);
  CL.carcScoreFeature(g, 0, 'city', 8);
  CL.carcScoreFeature(g, 1, 'road', 5);
  CL.carcScoreFeature(g, 2, 'field', 3);
  assert.deepStrictEqual(scores(g), [8, 5, 3]);

  const set = CL.carcSetFinalScore(g, 0, 42);
  assert.strictEqual(set.entry.kind, 'final');
  assert.strictEqual(set.entry.mode, 'set');
  assert.strictEqual(set.entry.feature, 'final');
  const add = CL.carcScoreFeature(g, 1, 'final', 7);
  assert.strictEqual(add.entry.kind, 'final');
  assert.strictEqual(add.entry.mode, 'add');
  CL.carcSetFinalScore(g, 2, 11);
  assert.deepStrictEqual(scores(g), [42, 12, 11]);

  let r = CL.carcUndo(g);
  assert.strictEqual(r.entry.kind, 'final');
  assert.strictEqual(r.entry.playerIdx, 2);
  assert.deepStrictEqual(r.scores, [42, 12, 3]);

  r = CL.carcUndo(g);
  assert.strictEqual(r.entry.mode, 'add');
  assert.strictEqual(r.entry.feature, 'final');
  assert.deepStrictEqual(r.scores, [42, 5, 3]);

  r = CL.carcUndo(g);
  assert.strictEqual(r.entry.mode, 'set');
  assert.deepStrictEqual(r.scores, [8, 5, 3]);
  assert.strictEqual(CL.carcCanUndo(g), true);
});

t('a tally typing session is one undo step, not one step per digit', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  CL.carcSetFinalScore(g, 0, 8, { coalesce: true });
  CL.carcSetFinalScore(g, 0, 84, { coalesce: true });
  CL.carcSetFinalScore(g, 0, 84, { coalesce: false });
  CL.carcSetFinalScore(g, 1, 7, { coalesce: true });
  CL.carcSetFinalScore(g, 1, 70, { coalesce: false });
  assert.strictEqual(g.undoStack.length, 2);
  assert.deepStrictEqual(scores(g), [84, 70]);
  assert.deepStrictEqual(CL.carcUndo(g).scores, [84, 0]);
  assert.deepStrictEqual(CL.carcUndo(g).scores, [0, 0]);
  assert.strictEqual(CL.carcCanUndo(g), false);
});

t('one turn entry undoes every player delta from that commit', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  CL.carcScoreFeature(g, 0, 'city', 4);
  const turn = CL.carcApplyTurn(g, [2, 6], {
    mode: 'detailed',
    by: 1,
    detail: { 'ca-road': 2, 'ca-field': 6, 'ca-cit': 0 }
  });
  assert.strictEqual(turn.ok, true);
  assert.strictEqual(turn.entry.kind, 'turn');
  assert.deepStrictEqual(turn.entry.features.map((f) => f.feature), ['road', 'field']);
  assert.deepStrictEqual(scores(g), [6, 6]);
  assert.strictEqual(g.rounds.length, 1);
  const r = CL.carcUndo(g);
  assert.strictEqual(r.entry.kind, 'turn');
  assert.deepStrictEqual(r.scores, [4, 0]);
  assert.strictEqual(g.rounds.length, 0);
});

t('stack cap follows MAX_UNDO_STACK when set, otherwise 60, and undo stops at the oldest kept snapshot', () => {
  const prev = global.MAX_UNDO_STACK;
  try {
    global.MAX_UNDO_STACK = 3;
    const g = CL.carcNewGame(['Ann']);
    for (let i = 1; i <= 5; i++) CL.carcScoreFeature(g, 0, 'city', 1);
    assert.strictEqual(g.players[0].score, 5);
    assert.strictEqual(g.undoStack.length, 3);
    assert.strictEqual(g.carcLog.length, 3);
    assert.deepStrictEqual(CL.carcUndo(g).scores, [4]);
    assert.deepStrictEqual(CL.carcUndo(g).scores, [3]);
    assert.deepStrictEqual(CL.carcUndo(g).scores, [2]);
    assert.strictEqual(CL.carcCanUndo(g), false);
    assert.deepStrictEqual(CL.carcUndo(g).scores, [2]);
    assert.strictEqual(g.players[0].score, 2);
  } finally {
    if (prev === undefined) delete global.MAX_UNDO_STACK;
    else global.MAX_UNDO_STACK = prev;
  }

  delete global.MAX_UNDO_STACK;
  assert.strictEqual(CL.DEFAULT_UNDO_CAP, 60);
  const g = CL.carcNewGame(['Ann']);
  for (let i = 0; i < 65; i++) CL.carcScoreFeature(g, 0, 'road', 1);
  assert.strictEqual(g.players[0].score, 65);
  assert.strictEqual(g.undoStack.length, 60);
  assert.strictEqual(g.carcLog.length, 60);
  for (let i = 0; i < 60; i++) assert.strictEqual(CL.carcUndo(g).ok, true);
  assert.strictEqual(g.players[0].score, 5);
  assert.strictEqual(CL.carcCanUndo(g), false);
  assert.strictEqual(CL.carcUndo(g).ok, false);
  assert.strictEqual(g.players[0].score, 5);
});

t('new game clears the stack', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  CL.carcScoreFeature(g, 0, 'city', 4);
  CL.carcScoreFeature(g, 1, 'field', 9);
  CL.carcSetFinalScore(g, 0, 20);
  assert.strictEqual(CL.carcCanUndo(g), true);
  CL.carcBeginNewGame(g);
  assert.strictEqual(CL.carcCanUndo(g), false);
  assert.strictEqual(g.undoStack.length, 0);
  assert.strictEqual(g.carcLog.length, 0);
  assert.strictEqual(CL.carcUndo(g).ok, false);

  const fresh = CL.carcNewGame(['Ann', 'Bo']);
  assert.strictEqual(CL.carcCanUndo(fresh), false);
  assert.deepStrictEqual(scores(fresh), [0, 0]);
  assert.strictEqual(fresh.type, 'carcassonne');
});

t('undo survives a reload because the stack is plain data on the game', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  CL.carcScoreFeature(g, 0, 'city', 4);
  CL.carcScoreFeature(g, 1, 'road', 2);
  CL.carcSetFinalScore(g, 0, 10, { coalesce: true });
  CL.carcSetFinalScore(g, 0, 15, { coalesce: true });
  const saved = JSON.parse(JSON.stringify(g));
  assert.ok(Array.isArray(saved.undoStack) && saved.undoStack.length === 3);
  const loaded = CL.carcNormalize(saved);
  assert.strictEqual(loaded._carcCoalesce, undefined);
  assert.strictEqual(CL.carcCanUndo(loaded), true);
  assert.deepStrictEqual(CL.carcUndo(loaded).scores, [4, 2]);
  assert.deepStrictEqual(CL.carcUndo(loaded).scores, [4, 0]);
  assert.deepStrictEqual(CL.carcUndo(loaded).scores, [0, 0]);
  assert.strictEqual(CL.carcCanUndo(loaded), false);
  assert.deepStrictEqual(CL.carcUndo(loaded).scores, [0, 0]);
});

t('reset is one undoable scoring action and restores every total', () => {
  const g = CL.carcNewGame(['Ann', 'Bo']);
  CL.carcSetFinalScore(g, 0, 84);
  CL.carcSetFinalScore(g, 1, 51);
  const r = CL.carcResetScores(g);
  assert.strictEqual(r.entry.kind, 'reset');
  assert.deepStrictEqual(scores(g), [0, 0]);
  assert.deepStrictEqual(CL.carcUndo(g).scores, [84, 51]);
});

t('unchanged scores and unknown features do not push a step', () => {
  const g = CL.carcNewGame(['Ann']);
  assert.strictEqual(CL.carcScoreFeature(g, 0, 'city', 0).ok, false);
  assert.strictEqual(CL.carcScoreFeature(g, 0, 'dragon', 4).ok, false);
  assert.strictEqual(CL.carcSetFinalScore(g, 0, 0).unchanged, true);
  CL.carcSetFinalScore(g, 0, 4);
  assert.strictEqual(CL.carcSetFinalScore(g, 0, 4).unchanged, true);
  assert.strictEqual(g.undoStack.length, 1);
  assert.strictEqual(CL.carcScoreFeature(g, 0, 'city', 99999).ok, true);
  assert.strictEqual(g.players[0].score, 9999);
  assert.deepStrictEqual(CL.carcUndo(g).scores, [4]);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
