// Merging one branch into another in memory, file by file, as git would: what merges by itself, and the
// conflicts, each with both sides and the version they started from. Nothing is written anywhere: a resolution is a
// choice per conflict (see resolvedText), and mergedAdapter() reads the result as a project like any other.

const BINARY = /\.(jar|zip|gz|tgz|png|jpe?g|gif|ico|pdf|class|p12|jks|keystore|pfx|der|bin|exe|dll|so)$/i;
const MAX_EDITS = 20000;   // past this many differing lines, a file is one conflict (no line-by-line merge)

// ------------------------------------------------------------------ lines

const split = (text) => (text == null ? [] : text.split('\n'));

/**
 * For each line of a, the line of b it is kept as (Myers' shortest edit script), else -1.
 * The common start and end are matched first; null when the files differ in too many lines.
 */
export function matchLines(a, b) {
  const map = new Int32Array(a.length).fill(-1);
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) { map[s] = s; s++; }
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; map[ea] = eb; }
  const n = ea - s;
  const m = eb - s;
  if (!n || !m) return map;
  // lines as numbers: comparing them is the inner loop
  const ids = new Map();
  const id = (l) => { let v = ids.get(l); if (v === undefined) ids.set(l, (v = ids.size)); return v; };
  const A = Int32Array.from({ length: n }, (_, i) => id(a[s + i]));
  const B = Int32Array.from({ length: m }, (_, i) => id(b[s + i]));
  const max = Math.min(n + m, MAX_EDITS);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) { found = d; break; }
    }
  }
  if (found < 0) return null;
  // back from the end: the diagonal runs are the kept lines
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const prev = trace[d];          // v before step d, indices k in [-d-1, d+1] at prev[k + d + 1]
    const at = (k) => prev[k + d + 1];
    const k = x - y;
    const pk = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    const sx = pk === k + 1 ? px : px + 1;   // where the snake of step d starts
    while (x > sx && y > sx - k) { x--; y--; map[s + x] = s + y; }
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) { x--; y--; map[s + x] = s + y; }
  return map;
}

/**
 * Three-way merge of texts (null: the file is absent there).
 * -> {hunks: [{lines} | {conflict: {base, source, target}}], conflicts}; source is what is merged into target.
 */
export function merge3(baseText, sourceText, targetText) {
  const base = split(baseText);
  const src = split(sourceText);
  const tgt = split(targetText);
  const ms = matchLines(base, src);
  const mt = matchLines(base, tgt);
  if (!ms || !mt) return { hunks: [{ conflict: { base, source: src, target: tgt } }], conflicts: 1 };
  const hunks = [];
  const same = (x, y) => x.length === y.length && x.every((l, i) => l === y[i]);
  const keep = (lines) => {
    if (!lines.length) return;
    const last = hunks.at(-1);
    if (last?.lines) last.lines.push(...lines);
    else hunks.push({ lines: [...lines] });
  };
  let i = 0;
  let js = 0;
  let jt = 0;
  while (i < base.length || js < src.length || jt < tgt.length) {
    if (i < base.length && ms[i] === js && mt[i] === jt) {   // the same on all three
      keep([base[i]]);
      i++; js++; jt++;
      continue;
    }
    // the next base line both sides kept: the end of what changed
    let k = i;
    while (k < base.length && !(ms[k] >= js && mt[k] >= jt)) k++;
    const b = base.slice(i, k);
    const s = src.slice(js, k < base.length ? ms[k] : src.length);
    const t = tgt.slice(jt, k < base.length ? mt[k] : tgt.length);
    if (same(s, b)) keep(t);                 // only the target changed it
    else if (same(t, b) || same(s, t)) keep(s);   // only the source did, or both the same way
    else hunks.push({ conflict: { base: b, source: s, target: t } });
    i = k;
    js += s.length;
    jt += t.length;
  }
  return { hunks, conflicts: hunks.filter((x) => x.conflict).length };
}

/**
 * The file's text with each conflict resolved: picks[n] for the n-th conflict is 'source', 'target', 'both'
 * (source's lines, then target's), 'base', or {text}. null while one is not.
 */
export function resolvedText(hunks, picks = {}, fallback = null) {
  const out = [];
  let n = 0;
  for (const h of hunks) {
    if (h.lines) { out.push(...h.lines); continue; }
    const lines = linesOf(h.conflict, picks[n++] ?? fallback);
    if (!lines) return null;
    out.push(...lines);
  }
  return out.join('\n');
}

export function linesOf(c, pick) {
  if (pick === 'source') return c.source;
  if (pick === 'target') return c.target;
  if (pick === 'base') return c.base;
  if (pick === 'both') return [...c.source, ...c.target];
  if (pick && typeof pick.text === 'string') return pick.text === '' ? [] : pick.text.split('\n');
  return null;
}

/** The text with git's conflict markers, for a file not resolved yet. */
export function markedText(hunks, names = { source: 'source', target: 'target' }) {
  return hunks.flatMap((h) => h.lines || [`<<<<<<< ${names.target}`, ...h.conflict.target, '=======', ...h.conflict.source, `>>>>>>> ${names.source}`]).join('\n');
}

// ------------------------------------------------------------------ revisions

/**
 * Merges source into target, from their merge base: every file either changed.
 * a: the adapter (at(rev) -> {list, read, ids?}).
 * -> [{path, kind, why?, base, source, target, hunks?, conflicts}] where kind is
 *    'source'  only the source changed it: the result is the source's (source null: deleted)
 *    'merged'  both did, in different places: hunks merge by themselves
 *    'conflict' both did, in the same place (why 'text'), or one deleted it (why 'deleted'), or it is binary
 * Files only the target changed are left out: merging changes nothing there.
 */
export async function mergeRevisions(a, { base, source, target }) {
  const [B, S, T] = await Promise.all([base, source, target].map((r) => a.at(r)));
  const [ib, is, it] = await Promise.all([B, S, T].map(idsOf));
  const paths = new Set([...ib.keys(), ...is.keys(), ...it.keys()]);
  const files = [];
  const read = (side, ids, path) => (ids.has(path) ? side.read(path) : null);
  await Promise.all([...paths].sort().map(async (path) => {
    const b = ib.get(path) ?? null;
    const s = is.get(path) ?? null;
    const t = it.get(path) ?? null;
    if (s === t || s === b) return;                                   // nothing to bring over
    if (t === b) return files.push({ path, kind: 'source', source: await read(S, is, path), target: await read(T, it, path), conflicts: 0 });
    const [bt, st, tt] = BINARY.test(path) ? [null, null, null] : await Promise.all([read(B, ib, path), read(S, is, path), read(T, it, path)]);
    if (BINARY.test(path) || s === null || t === null) {
      return files.push({ path, kind: 'conflict', why: BINARY.test(path) ? 'binary' : 'deleted', base: bt, source: st, target: tt, conflicts: 1 });
    }
    const m = merge3(bt, st, tt);
    files.push({ path, kind: m.conflicts ? 'conflict' : 'merged', why: m.conflicts ? 'text' : undefined, base: bt, source: st, target: tt, hunks: m.hunks, conflicts: m.conflicts });
  }));
  return files.sort((x, y) => x.path.localeCompare(y.path));
}

/** path -> blob id at one revision: the adapter's own, else the text (adapters without ids are small and local). */
async function idsOf(side) {
  if (side.ids) return side.ids();
  const paths = await side.list();
  return new Map(await Promise.all(paths.map(async (p) => [p, await side.read(p)])));
}

/**
 * The text a file has after the merge, with its resolution (picks for 'conflict' with hunks; 'source' or 'target'
 * for a whole file). undefined: unresolved; null: the file is deleted.
 */
export function resultOf(f, res = {}) {
  if (f.kind === 'source') return f.source;
  if (f.kind === 'merged') return resolvedText(f.hunks);
  if (f.why === 'text') { const t = resolvedText(f.hunks, res.picks); return t == null ? undefined : t; }
  return res.file === 'source' ? f.source : res.file === 'target' ? f.target : undefined;
}

/**
 * The target with the merge applied, read like any revision (unresolved conflicts keep the target's version).
 * target: the target's adapter; files: mergeRevisions(); resolutions: path -> {picks, file}.
 */
export function mergedAdapter(target, files, resolutions = new Map()) {
  const texts = new Map();
  for (const f of files) {
    const t = resultOf(f, resolutions.get(f.path));
    texts.set(f.path, t === undefined ? f.target : t);
  }
  return { ...overlayAdapter(target, texts), rev: 'MERGED' };
}

/** adapter with some files replaced: texts is path -> text, or null where the file is gone. */
export function overlayAdapter(adapter, texts) {
  return {
    ...adapter,
    list: async () => {
      const own = new Set(await adapter.list());
      for (const [p, t] of texts) { if (t == null) own.delete(p); else own.add(p); }
      return [...own].sort();
    },
    read: async (path) => {
      if (!texts.has(path)) return adapter.read(path);
      const t = texts.get(path);
      if (t == null) throw new Error(`${path}: not found`);
      return t;
    },
  };
}
