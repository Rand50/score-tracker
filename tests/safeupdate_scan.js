#!/usr/bin/env node
// Static scan for DELETE FROM x / UPDATE x SET ... with no WHERE clause.
// Why: PostgREST's authenticator role loads pg-safeupdate, which rejects such statements
// (SQLSTATE 21000 "DELETE requires a WHERE clause") even inside SECURITY DEFINER functions
// and on temp tables. The Supabase SQL console does not load it, so a console run proves nothing.
// Usage: node tests/safeupdate_scan.js file.sql ...   exit 1 when any offender is found inside
// a function body ($$ ... $$). Top-level offenders (migration scripts) are listed as INFO only.
// Fix: add "where true" (or a real predicate). Library: scan(text) -> [{line, kind, snippet, inFunction}]
'use strict';
const fs = require('fs');

function mask(src) { // blank out comments and '...' strings, keep $$ markers and newlines
  let out = '', i = 0; const n = src.length;
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  while (i < n) {
    const c = src[i], d = src[i + 1];
    if (c === '-' && d === '-') { let j = src.indexOf('\n', i); if (j < 0) j = n; out += blank(src.slice(i, j)); i = j; }
    else if (c === '/' && d === '*') { let j = src.indexOf('*/', i + 2); j = j < 0 ? n : j + 2; out += blank(src.slice(i, j)); i = j; }
    else if (c === "'") { let j = i + 1; while (j < n) { if (src[j] === "'" && src[j + 1] === "'") j += 2; else if (src[j] === "'") break; else j++; } j = Math.min(j + 1, n); out += "'" + blank(src.slice(i + 1, j - 1)) + (j - 1 > i ? "'" : ''); i = j; }
    else { out += c; i++; }
  }
  return out;
}

function scan(src) {
  // Dollar-quote blocks are function bodies (or DO blocks); strings inside them are masked
  // only after splitting, so quotes inside bodies do not confuse the outer pass.
  const res = [];
  const re = /\$([A-Za-z_]*)\$/g; let m; const blocks = []; let open = null;
  while ((m = re.exec(src))) {
    if (!open) open = { tag: m[0], start: m.index + m[0].length };
    else if (m[0] === open.tag) { blocks.push({ start: open.start, end: m.index }); open = null; }
  }
  const lineAt = (idx) => src.slice(0, idx).split('\n').length;
  const examine = (text, base, inFunction) => {
    const t = mask(text);
    const pats = [
      { kind: 'DELETE', re: /\bdelete\s+from\s+(?:only\s+)?[\w."]+/gi },
      { kind: 'UPDATE', re: /\bupdate\s+(?:only\s+)?[\w."]+(?:\s+(?:as\s+)?(?!set\b)\w+)?\s+set\b/gi },
    ];
    for (const p of pats) {
      let x;
      while ((x = p.re.exec(t))) {
        if (p.kind === 'UPDATE' && /\bdo\s*$/i.test(t.slice(Math.max(0, x.index - 12), x.index))) continue; // on conflict do update
        let depth = 0, hasWhere = false, j = x.index + x[0].length;
        for (; j < t.length; j++) {
          const ch = t[j];
          if (ch === '(') depth++;
          else if (ch === ')') { if (depth === 0) break; depth--; }
          else if (ch === ';' && depth === 0) break;
          else if (depth === 0 && /\b/.test(ch) && /^where\b/i.test(t.slice(j, j + 6)) && (j === 0 || /\W/.test(t[j - 1]))) { hasWhere = true; break; }
        }
        if (!hasWhere) res.push({ line: lineAt(base + x.index), kind: p.kind, snippet: text.slice(x.index, Math.min(j, x.index + 90)).replace(/\s+/g, ' ').trim(), inFunction });
      }
    }
  };
  // outside blocks
  let pos = 0;
  for (const b of blocks) { examine(src.slice(pos, b.start), pos, false); examine(src.slice(b.start, b.end), b.start, true); pos = b.end; }
  examine(src.slice(pos), pos, false);
  return res.sort((a, b) => a.line - b.line);
}

module.exports = { scan };
if (require.main === module) {
  let bad = 0;
  for (const f of process.argv.slice(2)) {
    for (const r of scan(fs.readFileSync(f, 'utf8'))) {
      console.log(`${r.inFunction ? 'OFFENDER' : 'info    '} ${f}:${r.line} ${r.kind} no WHERE: ${r.snippet}`);
      if (r.inFunction) bad++;
    }
  }
  console.log(bad ? `FAIL: ${bad} unqualified DELETE/UPDATE in function bodies` : 'PASS: no unqualified DELETE/UPDATE in function bodies');
  process.exit(bad ? 1 : 0);
}
