// node tools/test_merge.mjs: the in-memory merge (src/core/merge.js) against git's own on the same texts.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { matchLines, merge3, resolvedText, markedText, mergeRevisions, mergedAdapter, resultOf } from '../src/core/merge.js';

let fails = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const L = (s) => s.split('').join('\n');

// matching lines: a valid common subsequence, as long as the plain LCS
for (let n = 0; n < 300; n++) {
  const r = (len) => Array.from({ length: len }, () => 'abcd'[Math.floor(Math.random() * 4)]);
  const a = r(Math.floor(Math.random() * 30));
  const b = r(Math.floor(Math.random() * 30));
  const m = matchLines(a, b);
  let last = -1, count = 0, bad = false;
  m.forEach((j, i) => { if (j >= 0) { if (j <= last || a[i] !== b[j]) bad = true; last = j; count++; } });
  const lcs = (() => { const T = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0)); for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) T[i][j] = a[i] === b[j] ? T[i + 1][j + 1] + 1 : Math.max(T[i + 1][j], T[i][j + 1]); return T[0][0]; })();
  if (bad || count !== lcs) { fails++; console.log('FAIL matchLines', a.join(''), b.join(''), count, lcs); break; }
}

eq('clean: different places', resolvedText(merge3(L('abcdefg'), L('aXcdefg'), L('abcdefY')).hunks), L('aXcdefY'));
eq('adjacent edits conflict, as in git', merge3(L('abc'), L('aXc'), L('abY')).conflicts, 1);
eq('same change both sides', merge3(L('abc'), L('aXc'), L('aXc')).conflicts, 0);
const c = merge3(L('abcde'), L('abXde'), L('abYde'));
eq('conflict', c.hunks[1], { conflict: { base: ['c'], source: ['X'], target: ['Y'] } });
eq('pick source', resolvedText(c.hunks, { 0: 'source' }), L('abXde'));
eq('pick both', resolvedText(c.hunks, { 0: 'both' }), L('abXYde'));
eq('edit', resolvedText(c.hunks, { 0: { text: 'Z' } }), L('abZde'));
eq('unresolved', resolvedText(c.hunks), null);
eq('add/add', merge3(null, 'x', 'y').conflicts, 1);

// against git merge-file on random edits
const dir = mkdtempSync(join(tmpdir(), 'mfv-merge-'));
let compared = 0;
for (let n = 0; n < 400; n++) {
  const base = Array.from({ length: 12 + Math.floor(Math.random() * 20) }, (_, i) => `line ${i}`);
  const edit = (lines, tag) => {
    const out = [...lines];
    for (let e = 0; e < 1 + Math.floor(Math.random() * 3); e++) {
      const at = Math.floor(Math.random() * out.length);
      const kind = Math.random();
      if (kind < 0.4) out[at] = `${tag} ${at}`;
      else if (kind < 0.7) out.splice(at, 0, `${tag} new ${e}`);
      else out.splice(at, 1);
    }
    return out.join('\n');
  };
  const [b, s, t] = [base.join('\n'), edit(base, 'S'), edit(base, 'T')];
  writeFileSync(join(dir, 'b'), `${b}\n`); writeFileSync(join(dir, 's'), `${s}\n`); writeFileSync(join(dir, 't'), `${t}\n`);
  let gitClean = true;
  try { execFileSync('git', ['merge-file', '-p', '--diff3', join(dir, 't'), join(dir, 'b'), join(dir, 's')], { encoding: 'utf8' }); } catch { gitClean = false; }
  const m = merge3(b, s, t);
  if (gitClean) {
    const ours = resolvedText(m.hunks);
    const theirs = execFileSync('git', ['merge-file', '-p', join(dir, 't'), join(dir, 'b'), join(dir, 's')], { encoding: 'utf8' }).replace(/\n$/, '');
    // git merges a few adjacent edits we call conflicts (never the other way round)
    if (ours != null && ours !== theirs) { fails++; console.log('FAIL differs from git\n', b, '\n--\n', s, '\n--\n', t, '\n-- ours\n', ours, '\n-- git\n', theirs); break; }
    if (ours != null) compared++;
  } else if (!m.conflicts) { fails++; console.log('FAIL git conflicts, we did not\n', b, '\n--\n', s, '\n--\n', t); break; }
}

// whole revisions, through a tiny adapter
const revs = {
  base: { 'a.xml': L('abcd'), 'b.xml': '1', 'd.xml': 'gone', 'e.xml': L('xyz') },
  src: { 'a.xml': L('aXcd'), 'b.xml': '1', 'c.xml': 'new', 'e.xml': L('xQz') },
  tgt: { 'a.xml': L('abcY'), 'b.xml': '2', 'd.xml': 'changed', 'e.xml': L('xRz') },
};
const at = (rev) => ({ list: async () => Object.keys(revs[rev]), read: async (p) => revs[rev][p], ids: async () => new Map(Object.entries(revs[rev])) });
const files = await mergeRevisions({ at: async (r) => at(r) }, { base: 'base', source: 'src', target: 'tgt' });
eq('revisions', files.map((f) => [f.path, f.kind, f.why]), [['a.xml', 'merged', null], ['c.xml', 'source', null], ['d.xml', 'conflict', 'deleted'], ['e.xml', 'conflict', 'text']]);
const res = new Map([['e.xml', { picks: { 0: 'source' } }]]);
const merged = mergedAdapter(at('tgt'), files, res);
eq('merged list', await merged.list(), ['a.xml', 'b.xml', 'c.xml', 'd.xml', 'e.xml']);
eq('merged texts', await Promise.all(['a.xml', 'b.xml', 'c.xml', 'e.xml'].map((p) => merged.read(p))), [L('aXcY'), '2', 'new', L('xQz')]);
eq('unresolved keeps target', await mergedAdapter(at('tgt'), files).read('e.xml'), L('xRz'));
eq('markers', markedText(files[3].hunks, { source: 'feature', target: 'qa' }).split('\n')[1], '<<<<<<< qa');
eq('resultOf unresolved', resultOf(files[3]), undefined);

// a big file with edits far apart merges (no whole-file fallback)
const big = Array.from({ length: 6000 }, (_, i) => `  <step n="${i}"/>`);
const bs = [...big]; bs[10] = 'S'; const bt = [...big]; bt[5990] = 'T';
const t0 = performance.now();
const bm = merge3(big.join('\n'), bs.join('\n'), bt.join('\n'));
eq('big clean', [bm.conflicts, resolvedText(bm.hunks).split('\n')[10], resolvedText(bm.hunks).split('\n')[5990]], [0, 'S', 'T']);
const scattered = big.map((l, i) => (i % 7 === 0 ? `S${i}` : l)).join('\n');
const t1 = performance.now();
eq('scattered', merge3(big.join('\n'), scattered, bt.join('\n')).conflicts, 0);
console.log(`compared with git: ${compared} clean merges; big file ${Math.round(t1 - t0)} ms, scattered ${Math.round(performance.now() - t1)} ms`);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
