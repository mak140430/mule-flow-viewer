// Changes an assistant proposes in an answer, as edit blocks (ai_runner.py's SYSTEM asks for them):
//
//   ```edit src/main/mule/orders.xml
//   <<<<<<< SEARCH
//   the lines as they are now
//   =======
//   the lines to put there
//   >>>>>>> REPLACE
//   ```
//
// One block per file; SEARCH/REPLACE pairs may follow each other. An empty SEARCH makes a new file.
// And the changes kept in the browser session until they are pushed or discarded (createChanges).

import { matchLines, merge3, resolvedText } from './merge.js';

const START = /^<{5,9}\s*SEARCH\s*$/;
const MID = /^={5,9}\s*$/;
const END = /^>{5,9}\s*REPLACE\s*$/;

/** The SEARCH/REPLACE pairs of a block's body: [{search, replace}] (texts), [] while none is complete. */
export function parseEdit(body) {
  const pairs = [];
  let cur = null;
  let into = null;
  for (const line of String(body || '').replace(/\r\n?/g, '\n').split('\n')) {
    if (START.test(line)) { cur = { search: [], replace: [] }; into = cur.search; continue; }
    if (!cur) continue;
    if (MID.test(line) && into === cur.search) { into = cur.replace; continue; }
    if (END.test(line) && into === cur.replace) { pairs.push({ search: cur.search.join('\n'), replace: cur.replace.join('\n') }); cur = null; continue; }
    into.push(line);
  }
  return pairs;
}

// the numbers the files were sent with ("12\t<flow ..."), should an answer copy them
const NUMBERED = /^\d+\t/;
const unnumber = (lines) => (lines.length && lines.every((l) => NUMBERED.test(l)) ? lines.map((l) => l.replace(NUMBERED, '')) : lines);

/**
 * text with the pairs applied in order: {text} or {error}. text null: the file does not exist (only an empty SEARCH
 * applies, making it). A SEARCH must match one place: as written, else line by line ignoring indentation.
 */
export function applyEdit(text, pairs) {
  let out = text;
  for (const [i, p] of pairs.entries()) {
    const which = pairs.length > 1 ? ` (change ${i + 1})` : '';
    if (!p.search.trim()) {
      if (out != null && out.trim()) return { error: `The file exists already${which}.` };
      out = p.replace;
      continue;
    }
    if (out == null) return { error: 'There is no such file.' };
    const search = unnumber(p.search.split('\n')).join('\n');
    const at = out.indexOf(search);
    if (at >= 0) {
      if (out.indexOf(search, at + 1) >= 0) return { error: `The lines to change appear more than once${which}.` };
      // nothing in their place: the lines go, with their line break
      let endAt = at + search.length;
      if (!p.replace && (at === 0 || out[at - 1] === '\n') && out[endAt] === '\n') endAt++;
      out = out.slice(0, at) + p.replace + out.slice(endAt);
      continue;
    }
    // the same lines with other indentation or trailing spaces
    const lines = out.split('\n');
    const want = search.split('\n').map((l) => l.trim());
    while (want.length && !want.at(-1)) want.pop();
    const hits = [];
    for (let k = 0; k + want.length <= lines.length && hits.length < 2; k++) {
      if (want.every((w, j) => lines[k + j].trim() === w)) hits.push(k);
    }
    if (hits.length !== 1) return { error: hits.length ? `The lines to change appear more than once${which}.` : `The lines to change are not in the file${which}: it may have changed since.` };
    lines.splice(hits[0], want.length, ...(p.replace ? p.replace.split('\n') : []));
    out = lines.join('\n');
  }
  return { text: out };
}

/** A unified diff (git apply reads it) of one file; before/after null: absent. */
const NO_EOL = '\u0000';   // marks a last line without a newline: it differs from the same line with one

function linesOf(text) {
  if (!text) return [];
  const eol = text.endsWith('\n');
  const lines = (eol ? text.slice(0, -1) : text).split('\n');
  if (!eol) lines[lines.length - 1] += NO_EOL;
  return lines;
}

export function unifiedDiff(path, before, after, context = 3) {
  const a = linesOf(before);
  const b = linesOf(after);
  const map = matchLines(a, b) || new Int32Array(a.length).fill(-1);
  // the edit script: ' ' kept, '-' only in a, '+' only in b
  const ops = [];
  let j = 0;
  for (let i = 0; i < a.length; i++) {
    if (map[i] < 0) { ops.push(['-', a[i], i, j]); continue; }
    while (j < map[i]) { ops.push(['+', b[j], i, j]); j++; }
    ops.push([' ', a[i], i, j]);
    j++;
  }
  while (j < b.length) { ops.push(['+', b[j], a.length, j]); j++; }
  // changes closer than two contexts apart share a hunk
  const changed = ops.flatMap((o, i) => (o[0] === ' ' ? [] : [i]));
  const hunks = [];
  for (const i of changed) {
    const last = hunks.at(-1);
    if (last && i - last.lastChange <= context * 2) last.lastChange = i;
    else hunks.push({ start: Math.max(0, i - context), lastChange: i });
  }
  for (const x of hunks) x.end = Math.min(ops.length, x.lastChange + context + 1);
  if (!hunks.length) return '';
  const out = [];
  if (before == null) out.push('new file mode 100644');
  if (after == null) out.push('deleted file mode 100644');
  out.push(`--- ${before == null ? '/dev/null' : `a/${path}`}`, `+++ ${after == null ? '/dev/null' : `b/${path}`}`);
  for (const { start, end } of hunks) {
    const part = ops.slice(start, end);
    const oldN = part.filter((o) => o[0] !== '+').length;
    const newN = part.filter((o) => o[0] !== '-').length;
    const oldStart = oldN ? part.find((o) => o[0] !== '+')[2] + 1 : part[0][2];
    const newStart = newN ? part.find((o) => o[0] !== '-')[3] + 1 : part[0][3];
    out.push(`@@ -${oldStart},${oldN} +${newStart},${newN} @@`);
    for (const o of part) out.push(...(o[1].endsWith(NO_EOL) ? [o[0] + o[1].slice(0, -1), '\\ No newline at end of file'] : [o[0] + o[1]]));
  }
  return `diff --git a/${path} b/${path}\n${out.join('\n')}\n`;
}

/** Lines added and removed: {add, del}. */
export function countChanges(before, after) {
  const diff = unifiedDiff('x', before, after, 0).split('\n').filter((l) => !/^(---|\+\+\+|diff |@@|new file|deleted file)/.test(l));
  return { add: diff.filter((l) => l[0] === '+').length, del: diff.filter((l) => l[0] === '-').length };
}

/**
 * Your edit (base -> mine) onto the text as it is now (theirs): {text} or {conflict: true}. As a three-way merge, and
 * where both changed the same lines and one side's lines are the other's with more before or after them, the longer:
 * both made that change, one added to it.
 */
export function mergeEdit(base, mine, theirs) {
  const m = merge3(base, mine, theirs);
  const within = (short, long) => short.length < long.length
    && (short.every((l, i) => l === long[i]) || short.every((l, i) => l === long[long.length - short.length + i]));
  const picks = {};
  let n = 0;
  for (const x of m.hunks) {
    if (!x.conflict) continue;
    const { source, target } = x.conflict;
    const pick = within(target, source) ? 'source' : within(source, target) ? 'target' : null;
    if (!pick) return { conflict: true };
    picks[n++] = pick;
  }
  return { text: resolvedText(m.hunks, picks) };
}

/**
 * Kept changes onto where their branch is now: a file someone changed there since it was edited here gets both
 * changes (a three-way merge), unless they touch the same lines. kept: [{path, before, after}] (store.list());
 * readNow(path) -> the file's text at the branch's tip, null where absent.
 * -> {files: {path: text | null}, conflicts: [paths]}
 */
export async function rebaseChanges(kept, readNow) {
  const files = {};
  const conflicts = [];
  await Promise.all(kept.map(async (f) => {
    const now = await readNow(f.path);
    if (now === f.before || now === f.after) { files[f.path] = f.after; return; }
    // made, or deleted, here; changed there: nothing to merge
    if (f.before == null || f.after == null || now == null) { conflicts.push(f.path); return; }
    const m = mergeEdit(f.before, f.after, now);
    if (m.conflict) conflicts.push(f.path);
    else files[f.path] = m.text;
  }));
  return { files, conflicts: conflicts.sort() };
}

/** Branches nothing is pushed to directly: the default branch, and the usual names of shared ones. */
const STABLE = /^(main|master|trunk|develop|development|dev|int|integration|qa|test|testing|uat|sit|stage|staging|preprod|pre-prod|prod|production|live)$|^releases?[/-]/i;
export const isStableBranch = (name, defaultBranch = '') => {
  const n = String(name || '').replace(/^origin\//, '');
  return !!n && (n === String(defaultBranch || '').replace(/^origin\//, '') || STABLE.test(n));
};

/** A name git takes for a new branch (git check-ref-format, in short). */
export const validBranchName = (n) => /^[\w][\w./-]*$/.test(n) && !/\.\.|\/\/|\/$|\.$|\.lock$|@\{|\/\./.test(n);

/**
 * Changes to one branch of one project, kept in this browser session (sessionStorage) until pushed or discarded.
 * files: path -> {before, after}: before is the branch's text when first changed (null: a new file), after null: deleted.
 * meta: {isNew, from, fromSha} once known: a new branch starts at `from` (fromSha), where its files are read.
 */
export function createChanges(key, branch = '') {
  const storeKey = `mfv.changes.${key}`;
  let files = new Map();
  let applied = new Map();   // edit block id -> its path: what was added, so an answer shows it as added
  try {
    const saved = JSON.parse(sessionStorage.getItem(storeKey) || '{}');
    files = new Map(Object.entries(saved.files || {}));
    applied = new Map(saved.applied || []);
  } catch { /* none */ }
  let version = 0;
  let meta = null;
  try { meta = JSON.parse(sessionStorage.getItem(storeKey) || '{}').meta || null; } catch { /* none */ }
  const listeners = new Set();
  const save = () => {
    try {
      if (files.size || meta) sessionStorage.setItem(storeKey, JSON.stringify({ files: Object.fromEntries(files), applied: [...applied], meta }));
      else sessionStorage.removeItem(storeKey);
    } catch { /* full */ }
    version++;
    for (const fn of listeners) fn();
  };
  return {
    key,
    branch,
    get meta() { return meta; },
    setMeta(m) { meta = m; save(); },
    get size() { return files.size; },
    get version() { return version; },
    applied: (id) => applied.has(id),
    list: () => [...files].map(([path, f]) => ({ path, ...f })).sort((x, y) => x.path.localeCompare(y.path)),
    has: (path) => files.has(path),
    /** The text with the changes so far, or undefined where this file has none. */
    textOf: (path) => (files.has(path) ? files.get(path).after : undefined),
    /** id: the edit block's, when one made this change. */
    set(path, before, after, id) {
      if (id) applied.set(id, path);
      const was = files.get(path);
      const first = was ? was.before : before;
      if (first === after) files.delete(path);
      else files.set(path, { before: first, after });
      save();
    },
    discard(path) {
      files.delete(path);
      for (const [id, p] of applied) if (p === path) applied.delete(id);
      save();
    },
    clear() { files.clear(); applied.clear(); save(); },
    patch: () => [...files].sort(([x], [y]) => x.localeCompare(y)).map(([p, f]) => unifiedDiff(p, f.before, f.after)).join(''),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/**
 * Where the element `node` (parsed from `src`) is in `text`, which may differ from `src` (other changes kept since):
 * {start, end} | {error}. Found by its own markup, once, outside comments and CDATA.
 */
export function locateElement(text, src, node) {
  const piece = src.slice(node.start, node.end);
  if (text === src) return { start: node.start, end: node.end };
  const quoted = [...text.matchAll(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g)].map((m) => [m.index, m.index + m[0].length]);
  const at = [];
  for (let i = text.indexOf(piece); i >= 0; i = text.indexOf(piece, i + 1)) if (!quoted.some(([a, b]) => i >= a && i < b)) at.push(i);
  if (at.length !== 1) return { error: at.length ? 'This element is in the file more than once: change it in the XML.' : 'This element is not in the file any more.' };
  return { start: at[0], end: at[0] + piece.length };
}

/**
 * `text` without the element `node` (parsed from `src`, which `text` may differ from: other changes kept since):
 * its lines go when it has them to itself. -> {text} | {error}
 */
export function removeElement(text, src, node) {
  const found = locateElement(text, src, node);
  if (found.error) return { error: found.error.replace('change it in', 'delete it in') };
  let { start, end } = found;
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  let lineEnd = text.indexOf('\n', end);
  if (lineEnd < 0) lineEnd = text.length;
  if (!text.slice(lineStart, start).trim() && !text.slice(end, lineEnd).trim()) {
    start = lineStart;
    end = Math.min(lineEnd + 1, text.length);
  }
  return { text: text.slice(0, start) + text.slice(end) };
}
