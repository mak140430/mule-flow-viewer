// node tools/test_edits.mjs: edit blocks (src/core/edits.js), and their patches against git apply.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEdit, applyEdit, unifiedDiff, countChanges, rebaseChanges, mergeEdit } from '../src/core/edits.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const xml = '<flow name="a">\n\t<logger message="one"/>\n\t<logger message="two"/>\n</flow>';
const block = '<<<<<<< SEARCH\n\t<logger message="one"/>\n=======\n\t<logger message="uno"/>\n\t<logger message="extra"/>\n>>>>>>> REPLACE\n<<<<<<< SEARCH\n\t<logger message="two"/>\n=======\n>>>>>>> REPLACE';
const pairs = parseEdit(block);
eq('parse', pairs.length, 2);
eq('apply', applyEdit(xml, pairs).text, '<flow name="a">\n\t<logger message="uno"/>\n\t<logger message="extra"/>\n</flow>');
eq('partial block', parseEdit('<<<<<<< SEARCH\nx\n=======\ny').length, 0);
eq('other indentation', applyEdit(xml, parseEdit('<<<<<<< SEARCH\n    <logger message="two"/>  \n=======\n\t<logger message="2"/>\n>>>>>>> REPLACE')).text.split('\n')[2], '\t<logger message="2"/>');
eq('numbered lines', applyEdit(xml, parseEdit('<<<<<<< SEARCH\n2\t\t<logger message="one"/>\n=======\n\t<x/>\n>>>>>>> REPLACE')).text.split('\n')[1], '\t<x/>');
eq('not there', !!applyEdit(xml, parseEdit('<<<<<<< SEARCH\nnope\n=======\nx\n>>>>>>> REPLACE')).error, true);
eq('twice', applyEdit('a\nb\na', parseEdit('<<<<<<< SEARCH\na\n=======\nc\n>>>>>>> REPLACE')).error, 'The lines to change appear more than once.');
eq('new file', applyEdit(null, parseEdit('<<<<<<< SEARCH\n=======\nhello\n>>>>>>> REPLACE')).text, 'hello');
eq('new file exists', !!applyEdit('x', parseEdit('<<<<<<< SEARCH\n=======\nhello\n>>>>>>> REPLACE')).error, true);
eq('count', countChanges(xml, applyEdit(xml, pairs).text), { add: 2, del: 2 });

// patches that git applies, giving the same text
const dir = mkdtempSync(join(tmpdir(), 'mfv-edits-'));
execFileSync('git', ['init', '-q', dir]);
let applied = 0;
for (let n = 0; n < 200; n++) {
  const base = Array.from({ length: 5 + Math.floor(Math.random() * 40) }, (_, i) => `line ${i}`);
  const after = [...base];
  for (let e = 0; e < 1 + Math.floor(Math.random() * 4); e++) {
    const at = Math.floor(Math.random() * (after.length + 1));
    const r = Math.random();
    if (r < 0.4) after.splice(at, 0, `new ${e}`); else if (r < 0.7) after.splice(at, 1); else if (at < after.length) after[at] = `changed ${e}`;
  }
  const eol = () => (Math.random() < 0.7 ? "\n" : "");
  const [b, a] = [`${base.join("\n")}${eol()}`, `${after.join("\n")}${eol()}`];
  if (a === b) continue;
  writeFileSync(join(dir, 'f.txt'), b);
  writeFileSync(join(dir, 'p.diff'), unifiedDiff('f.txt', b, a));
  try { execFileSync('git', ['-C', dir, 'apply', 'p.diff'], { stdio: 'pipe' }); } catch (e) { fails++; console.log('FAIL git apply', e.stderr?.toString(), '\n', readFileSync(join(dir, 'p.diff'), 'utf8')); break; }
  if (readFileSync(join(dir, 'f.txt'), 'utf8') !== a) { fails++; console.log('FAIL applied text differs'); break; }
  applied++;
}
// a new file and a deleted one
writeFileSync(join(dir, 'p.diff'), unifiedDiff('new.txt', null, 'hi\n'));
execFileSync('git', ['-C', dir, 'apply', 'p.diff']);
eq('new file patch', readFileSync(join(dir, 'new.txt'), 'utf8'), 'hi\n');
console.log(`git applied ${applied} patches`);

// kept changes onto a branch someone pushed to since
{
  const base = 'a\nb\nc\nd\ne\nf\ng\n';
  const kept = [
    { path: 'same.txt', before: base, after: base.replace('b', 'B') },          // untouched there
    { path: 'merged.txt', before: base, after: base.replace('b', 'B') },        // changed elsewhere there
    { path: 'clash.txt', before: base, after: base.replace('d', 'D') },         // the same line there
    { path: 'new.txt', before: null, after: 'x\n' },                            // made here, absent there
    { path: 'gone.txt', before: base, after: null },                            // deleted here, changed there
  ];
  const now = { 'same.txt': base, 'merged.txt': base.replace('f', 'F'), 'clash.txt': base.replace('d', 'd2'), 'new.txt': null, 'gone.txt': base.replace('a', 'A') };
  const r = await rebaseChanges(kept, async (p) => now[p]);
  eq('rebase: untouched file as kept', r.files['same.txt'], base.replace('b', 'B'));
  eq('rebase: both changes in a file changed elsewhere', r.files['merged.txt'], 'a\nB\nc\nd\ne\nF\ng\n');
  eq('rebase: new file', r.files['new.txt'], 'x\n');
  eq('rebase: the same lines changed, or deleted here and changed there: conflicts', r.conflicts, ['clash.txt', 'gone.txt']);
  const already = await rebaseChanges([{ path: 'p', before: 'a\n', after: 'b\n' }], async () => 'b\n');
  const o = 'a\nX\n';
  eq('edit: theirs is mine with less: mine', mergeEdit(o, 'a\nY\nmore\n', 'a\nY\n'), { text: 'a\nY\nmore\n' });
  eq('edit: mine is theirs with less: theirs', mergeEdit(o, 'a\nY\n', 'pre\na\nY\nmore\n'.replace('pre\n', '')), { text: 'a\nY\nmore\n' });
  eq('edit: different changes to one line: conflict', mergeEdit(o, 'a\nY\n', 'a\nZ\n'), { conflict: true });
  eq('rebase: already there', already, { files: { p: 'b\n' }, conflicts: [] });
}
{
  const { removeElement } = await import('../src/core/edits.js');
  const { parseXml } = await import('../src/core/xml.js');
  const src = '<flow name="f">\n  <logger level="INFO"\n    message="x"/>\n  <set-payload value="1"/>\n</flow>\n';
  const { root } = parseXml(src);
  const logger = root.children.find((c) => c.local === 'logger');
  const r = removeElement(src, src, logger);
  eq('remove: whole lines go', r.text, '<flow name="f">\n  <set-payload value="1"/>\n</flow>\n');
  const other = '<!-- added -->\n' + src;
  eq('remove: found in a changed text', removeElement(other, src, logger).text, '<!-- added -->\n<flow name="f">\n  <set-payload value="1"/>\n</flow>\n');
  eq('remove: gone', !!removeElement('<flow/>', src, logger).error, true);
  eq('remove: not the copy in a comment', removeElement('<!-- was: ' + src.slice(logger.start, logger.end) + ' -->\n' + src, src, logger).text, '<!-- was: ' + src.slice(logger.start, logger.end) + ' -->\n<flow name="f">\n  <set-payload value="1"/>\n</flow>\n');
  eq('remove: only in a comment', !!removeElement('<!-- ' + src.slice(logger.start, logger.end) + ' --><flow/>', src, logger).error, true);
  const inline = '<flow name="f"><logger level="INFO"\n    message="x"/><set-payload value="1"/></flow>';
  const l2 = parseXml(inline).root.children.find((c) => c.local === 'logger');
  eq('remove: inline', removeElement(inline, inline, l2).text, '<flow name="f"><set-payload value="1"/></flow>');
}
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
