// Carcassonne Undo tests. v28 (UI-007 B): the old #cc-undo pill is gone; the dock slot #v262-undo is the only Undo and reaches
// carcUndo / carcCanUndo through Scoring's TallyDockUndo ('carcassonne'). ROOT = tree to test (default: the tree one directory up).
// MERGED=1 => the tree has scoring/v28-undo-log (window.TallyDockUndo); MERGED=0 => the dock slot must stay disabled. Viewports: phone402, ipadP, desk.
const path = require('path');
const L = require(path.join(__dirname, 'lib262.js'));
const ROOT = process.env.ROOT || path.join(__dirname, '..'); const MERGED = process.env.MERGED !== '0'; const PORT = Number(process.env.PORT || 54911);
let pass = 0, fail = 0; const fails = [];
const check = (n, ok, d) => { if (ok) pass++; else { fail++; fails.push(n); console.log('FAIL ' + n + (d !== undefined ? ' :: ' + JSON.stringify(d) : '')); } };
(async () => {
  const S = L.serve(ROOT, PORT); const b = await L.chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  for (const vp of L.VPS.filter((v) => ['phone402', 'ipadP', 'desk'].includes(v.n))) {
    const T = (s) => `[${vp.n}] ${s}`; const { P, errs } = await L.open(b, vp, PORT);
    const st = () => P.evaluate(() => { const u = document.getElementById('v262-undo');
      return { has: !!u, old: !!document.getElementById('cc-undo') || !!document.getElementById('cc-top'), disabled: u.disabled, vis: u.checkVisibility(), label: u.textContent.trim(), can: typeof window.carcCanUndo === 'function' ? window.carcCanUndo() : null, rect: u.getBoundingClientRect().toJSON(),
        h: getComputedStyle(u).height, scores: [...document.querySelectorAll('#cc-list .cc-row input')].map((i) => i.value) }; });
    await P.evaluate(() => { window.showView('new'); window.quickStart('carcassonne'); }); await L.sleep(450);
    await P.evaluate(() => { for (const n of ['Audrey', 'Zach', 'Sam']) { const i = document.getElementById('new-player-name'); if (i) { i.value = n; window.addPlayer(); } } window.startGame(); }); await L.sleep(800);
    let s = await st();
    if (!MERGED) {
      check(T('without TallyDockUndo the dock Undo stays disabled (no dead button) and the old pill is gone'), s.has && s.disabled && !s.old, s);
      await P.close(); continue;
    }
    check(T('new game: dock Undo visible, labeled "Undo", >= 44px tall, disabled; carcCanUndo() === false; old pill gone'), s.vis && s.label === 'Undo' && parseFloat(s.h) >= 44 && s.disabled && s.can === false && !s.old, s);
    const inp = P.locator('#cc-list .cc-row input').first();
    await inp.click(); await P.keyboard.type('12'); await L.sleep(120); s = await st();
    check(T('after typing a score (2 digits = one entry): dock Undo enabled, carcCanUndo() === true'), !s.disabled && s.can === true && s.scores[0] === '12', s);
    await P.locator('#v262-undo').click(); await L.sleep(250); s = await st();
    check(T('Undo reverts the whole typed entry in one step (score box back to empty) and the dock Undo is disabled again; carcCanUndo() === false'), s.disabled && s.can === false && (s.scores[0] === '' || s.scores[0] === '0'), s);
    // second entry in another player's box, then a reload
    await P.locator('#cc-list .cc-row input').nth(1).click(); await P.keyboard.type('7'); await P.locator('#cc-list .cc-row input').nth(2).click(); await P.keyboard.type('3'); await L.sleep(150); s = await st();
    check(T('two entries: dock Undo enabled'), !s.disabled && s.can === true, s);
    await P.locator('#v262-undo').click(); await L.sleep(250); s = await st();
    check(T('one Undo reverts only the last entry; the dock Undo stays enabled (one entry left)'), !s.disabled && s.can === true && s.scores[1] === '7' && (s.scores[2] === '' || s.scores[2] === '0'), s);
    await P.reload({ waitUntil: 'networkidle' }); await L.sleep(1500);
    await P.evaluate(() => { try { window.showView('active'); } catch (e) {} }); await L.sleep(500);
    const live = await P.evaluate(() => ({ t: window.ScoreTracker.getState().currentGame && window.ScoreTracker.getState().currentGame.type }));
    s = await st();
    check(T('after a reload the Carcassonne game is still open'), live.t === 'carcassonne', live);
    check(T('after a reload the dock Undo is still enabled and carcCanUndo() === true'), !s.disabled && s.can === true && s.vis, s);
    await P.locator('#v262-undo').click(); await L.sleep(250); s = await st();
    check(T('Undo after the reload reverts the saved entry (score back to empty) and disables the dock Undo'), s.disabled && s.can === false && (s.scores[1] === '' || s.scores[1] === '0'), s);
    // reset is one undoable step, via the dock Undo
    await P.locator('#cc-list .cc-row input').first().click(); await P.keyboard.type('9'); await L.sleep(150);
    await P.locator('#cc-reset').click(); await L.sleep(300);
    // v28: the reset asks in the themed sheet (#tt-dlg), not a native confirm
    const ask = await P.evaluate(() => { const d = document.getElementById('tt-dlg'); return d && !d.hidden ? document.getElementById('tt-dlg-msg').textContent : null; });
    check(T('Reset asks in the themed sheet: "Reset every score to 0?"'), ask === 'Reset every score to 0?', ask);
    if (ask) { await P.locator('#tt-dlg-ok').click(); await L.sleep(300); }
    s = await st();
    check(T('after Reset the scores are 0 and Undo is enabled (the reset is a step)'), !s.disabled && s.can === true && s.scores.every((x) => x === '' || x === '0'), s);
    await P.locator('#v262-undo').click(); await L.sleep(250); s = await st();
    check(T('Undo reverts the reset (9 is back)'), s.scores[0] === '9' && s.can === true, s);
    check(T('no page errors'), errs.length === 0, errs.slice(0, 3));
    await P.close();
  }
  await b.close(); S.close();
  console.log(`${fail ? fail + ' FAILED' : 'ALL PASS'} (${pass + fail} checks)`); process.exit(fail ? 1 : 0);
})();
