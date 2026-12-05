// The conflicts of a merge (merge.js), file by file: both sides of each, and a choice to make for it. Choices are
// only kept in the page (the caller keeps them for the browser session); nothing is written to the repository.

import { h } from './dom.js';
import { highlightXml, highlightDataWeave } from './dataweave.js';
import { linesOf, resultOf } from './merge.js';
import { parseXml } from './xml.js';

const CONTEXT = 3;   // unchanged lines shown around a conflict

const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

function code(lines, path, cls = '') {
  const text = lines.join('\n');
  const html = /\.xml$/.test(path) ? highlightXml(text) : /\.dwl$/.test(path) ? highlightDataWeave(text) : escape(text);
  return h(`pre.code.merge-code${cls}`, h('code', { html: html || ' ' }));
}

/** Whether a resolved file still parses (XML only): the message, or ''. */
export function problemOf(path, text) {
  if (!/\.xml$/.test(path) || text == null) return '';
  try { parseXml(text); return ''; } catch (e) { return e.message; }
}

/**
 * opts: {files, names: {source, target}, resolutions: Map path -> {picks, file, suggest}, onChange(), onOpen(path), onResult(),
 *   suggest?(f, n) -> Promise<{lines, why, by, model} | {error}>: an assistant's proposal for the n-th conflict of f,
 *   who?() -> the assistant's name ('' when there is none)}
 */
export function renderMergeView(opts) {
  const { files, names } = opts;
  const root = h('div.merge-view');
  const order = { conflict: 0, merged: 1, source: 2 };
  const sorted = [...files].sort((a, b) => order[a.kind] - order[b.kind] || a.path.localeCompare(b.path));
  const sections = new Map();

  const head = h('div.merge-head');
  // the merge pushed as a branch, once nothing is open (opts.pushBar() -> element, made once)
  const pushSlot = h('div.merge-push');
  let pushEl = null;
  function paintHead() {
    const open = files.filter((f) => f.kind === 'conflict' && resultOf(f, opts.resolutions.get(f.path)) === undefined).length;
    if (opts.pushBar && sorted.length) {
      if (!open && !pushEl) pushSlot.replaceChildren((pushEl = opts.pushBar()) || '');
      if (open && pushEl && !pushEl.dataset.pushed) { pushEl = null; pushSlot.replaceChildren(); }
    }
    const total = files.filter((f) => f.kind === 'conflict').length;
    const ready = readySuggestions();
    head.replaceChildren(...[
      h('strong', `${names.source} into ${names.target}`),
      h('span.muted', [`${files.length} ${files.length === 1 ? 'file' : 'files'}`,
        total ? (open ? `${open} of ${total} ${total === 1 ? 'conflict' : 'conflicts'} to resolve` : `${total === 1 ? 'conflict' : 'all conflicts'} resolved`) : 'no conflicts'].join(' · ')),
      h('span.spacer'),
      ready.length ? h('button.run-button', { onclick: useSuggestions, title: 'Use every suggestion shown; each can still be changed' }, `Use ${ready.length === 1 ? 'the suggestion' : `all ${ready.length} suggestions`}`) : null,
      opts.suggest && open ? h('button', { onclick: suggestAll, title: `Ask ${opts.who?.() || 'Claude Code or Codex'} how to resolve every open conflict, one after another; you still pick each` }, 'Suggest all') : null,
      h('button.run-button', { onclick: opts.onResult, title: `${names.target} as it would be after the merge${open ? `; where a conflict is open, ${names.target}'s version` : ''}` }, 'See the result'),
    ].filter(Boolean));
  }

  function paint(f) {
    const res = opts.resolutions.get(f.path) || {};
    const result = resultOf(f, res);
    const problem = result !== undefined ? problemOf(f.path, result) : '';
    const state = f.kind !== 'conflict' ? f.kind : result === undefined ? 'open' : 'resolved';
    const badge = { source: `from ${names.source}`, merged: 'merges', open: 'conflict', resolved: 'resolved' }[state];
    const title = h('div.merge-file-head',
      h('button.link', { onclick: () => opts.onOpen(f.path), title: 'Show it on the canvas' }, f.path),
      h(`span.merge-badge.is-${state}`, badge),
      f.kind === 'conflict' && f.conflicts > 1 ? h('span.muted', `${f.conflicts} places`) : null,
      problem ? h('span.merge-problem', { title: problem }, 'Not valid XML') : null);
    const body = f.kind !== 'conflict' ? null
      : f.why === 'text' ? textConflicts(f, res)
        : wholeFile(f, res);
    const el = h(`section.merge-file.is-${state}`, title, body);
    sections.get(f.path)?.replaceWith(el);
    sections.set(f.path, el);
    return el;
  }

  function change(f, update) {
    const res = { picks: {}, ...opts.resolutions.get(f.path) };
    update(res);
    opts.resolutions.set(f.path, res);
    opts.onChange();
    // a suggestion that arrives after this view was replaced (the route drew the merge again): the shown one repaints
    if (!root.isConnected) { opts.onStale?.(); return; }
    paint(f);
    paintHead();
  }

  /** One file both sides changed in the same places: the unchanged lines around each place, then the place. */
  function textConflicts(f, res) {
    const out = [];
    let n = 0;
    f.hunks.forEach((hunk, i) => {
      if (hunk.lines) {
        const before = i > 0;
        const after = i < f.hunks.length - 1;
        const l = hunk.lines;
        if (l.length <= CONTEXT * 2 + 1 || !(before && after)) {
          const shown = before && after ? l : before ? l.slice(0, CONTEXT) : l.slice(-CONTEXT);
          const hidden = l.length - shown.length;
          if (!before && hidden) out.push(h('div.merge-skip.muted', `${hidden} lines`));
          out.push(code(shown, f.path, '.context'));
          if (before && !after && hidden) out.push(h('div.merge-skip.muted', `${hidden} lines`));
        } else {
          out.push(code(l.slice(0, CONTEXT), f.path, '.context'), h('div.merge-skip.muted', `${l.length - CONTEXT * 2} lines`), code(l.slice(-CONTEXT), f.path, '.context'));
        }
        return;
      }
      out.push(conflictCard(f, hunk.conflict, n++, res));
    });
    return h('div.merge-body', out);
  }

  function conflictCard(f, c, n, res) {
    const pick = res.picks?.[n];
    const set = (p) => change(f, (r) => { r.picks = { ...r.picks }; if (p === undefined) delete r.picks[n]; else r.picks[n] = p; });
    const lines = linesOf(c, pick);
    if (lines && !res.editing?.[n]) {
      const how = { source: `${names.source}'s`, target: `${names.target}'s`, both: 'both', base: 'the original' }[pick]
        || (pick.by ? `${pick.by}'s suggestion` : 'edited');
      return h('div.merge-hunk.done',
        h('div.merge-hunk-bar', h('span.muted', `Using ${how}`), h('span.spacer'),
          h('button', { onclick: () => edit(f, n, lines) }, 'Edit'), h('button', { onclick: () => set(undefined) }, 'Change')),
        lines.length ? code(lines, f.path) : h('div.merge-skip.muted', 'no lines'));
    }
    if (res.editing?.[n]) return editor(f, n, res.editing[n]);
    const side = (key) => h('div.merge-side',
      h('div.merge-side-name', names[key]),
      c[key].length ? code(c[key], f.path) : h('div.merge-skip.muted', 'removed these lines'));
    const sug = res.suggest?.[n];
    return h('div.merge-hunk',
      h('div.merge-sides', side('source'), side('target')),
      c.base.length ? h('details.merge-base', h('summary.muted', 'Before either change'), code(c.base, f.path)) : null,
      sug ? suggestion(f, n, sug, set) : null,
      h('div.merge-actions',
        h('button', { onclick: () => set('source') }, `Use ${names.source}`),
        h('button', { onclick: () => set('target') }, `Use ${names.target}`),
        h('button', { onclick: () => set('both'), title: `${names.source}'s lines, then ${names.target}'s` }, 'Both'),
        h('button', { onclick: () => edit(f, n, [...c.source, ...c.target]) }, 'Edit'),
        opts.suggest && !sug ? h('button', { onclick: () => suggest(f, n), title: `Ask ${opts.who?.() || 'Claude Code or Codex'} how to resolve it` }, 'Suggest') : null));
  }

  /** An assistant's proposal for a conflict: its reason and lines, to use, edit or dismiss. */
  function suggestion(f, n, sug, set) {
    const dismiss = () => change(f, (r) => { r.suggest = { ...r.suggest }; delete r.suggest[n]; });
    if (sug.pending) return h('div.merge-suggest', h('div.merge-hunk-bar', h('span.muted', `Asking ${sug.by || 'the assistant'}…`), h('span.ask-typing', h('i'), h('i'), h('i'))));
    if (sug.error) {
      return h('div.merge-suggest.failed', h('div.merge-hunk-bar', h('span.merge-problem', sug.error), h('span.spacer'),
        h('button', { onclick: () => suggest(f, n) }, 'Try again'), h('button', { onclick: dismiss }, 'Dismiss')));
    }
    return h('div.merge-suggest',
      h('div.merge-hunk-bar', h('strong', `${sug.by || 'Suggested'}`), sug.model ? h('span.muted', sug.model) : null, h('span.spacer'),
        h('button.run-button', { onclick: () => set({ text: sug.lines.join('\n'), by: sug.by || 'the assistant' }) }, 'Use this'),
        h('button', { onclick: () => edit(f, n, sug.lines) }, 'Edit'),
        h('button', { onclick: dismiss }, 'Dismiss')),
      sug.why ? h('div.merge-why', sug.why) : null,
      sug.lines.length ? code(sug.lines, f.path) : h('div.merge-skip.muted', 'no lines: both changes go'));
  }

  async function suggest(f, n) {
    change(f, (r) => { r.suggest = { ...r.suggest, [n]: { pending: true, by: opts.who?.() } }; });
    let s;
    try { s = await opts.suggest(f, n); } catch (e) { s = { error: e.message }; }
    change(f, (r) => { r.suggest = { ...r.suggest, [n]: s }; });
  }

  /** Conflicts with a suggestion shown and nothing picked yet: [{f, n, sug}]. */
  function readySuggestions() {
    const out = [];
    for (const f of sorted) {
      const r = opts.resolutions.get(f.path);
      for (const [n, sug] of Object.entries(r?.suggest || {})) {
        if (r.picks?.[n] == null && sug.lines && !sug.pending && !sug.error) out.push({ f, n, sug });
      }
    }
    return out;
  }

  function useSuggestions() {
    for (const { f, n, sug } of readySuggestions()) {
      change(f, (r) => { r.picks = { ...r.picks, [n]: { text: sug.lines.join('\n'), by: sug.by || 'the assistant' } }; });
    }
  }

  async function suggestAll() {
    for (const f of sorted) {
      if (f.why !== 'text') continue;
      for (let n = 0; n < f.conflicts; n++) {
        const r = opts.resolutions.get(f.path) || {};
        if (opts.wanted && !opts.wanted()) return;   // the merge is no longer on screen
        if (r.picks?.[n] == null && (!r.suggest?.[n] || r.suggest[n].error)) await suggest(f, n);
      }
    }
  }

  function edit(f, n, lines) {
    change(f, (r) => { r.editing = { ...r.editing, [n]: lines.join('\n') }; });
  }

  function editor(f, n, text) {
    const area = h('textarea.merge-edit.mono', { spellcheck: 'false', rows: Math.min(24, Math.max(4, text.split('\n').length + 1)) });
    area.value = text;
    const done = (save) => change(f, (r) => {
      r.editing = { ...r.editing };
      delete r.editing[n];
      if (save) r.picks = { ...r.picks, [n]: { text: area.value } };
    });
    setTimeout(() => area.focus());
    return h('div.merge-hunk.editing', area,
      h('div.merge-actions', h('button.run-button', { onclick: () => done(true) }, 'Use this'), h('button', { onclick: () => done(false) }, 'Cancel')));
  }

  /** Deleted on one side and changed on the other, or binary: one side or the other, whole. */
  function wholeFile(f, res) {
    const set = (p) => change(f, (r) => { r.file = p; });
    const what = (key) => (f[key] == null ? `deleted on ${names[key]}` : `changed on ${names[key]}`);
    const use = (key) => (f[key] == null ? `Delete it` : `Keep ${names[key]}'s`);
    return h('div.merge-body',
      h('div.merge-hunk-bar', h('span', f.why === 'binary' ? 'A binary file changed on both sides.' : `${what('source')[0].toUpperCase()}${what('source').slice(1)}, ${what('target')}.`)),
      h('div.merge-actions',
        ['source', 'target'].map((k) => h(`button${res.file === k ? '.active' : ''}`, { onclick: () => set(res.file === k ? undefined : k) },
          f.why === 'binary' ? `Use ${names[k]}'s` : use(k)))));
  }

  paintHead();
  if (opts.autoSuggest && opts.suggest) setTimeout(suggestAll);
  root.repaint = () => { sorted.forEach(paint); paintHead(); };
  root.append(head, pushSlot, ...(sorted.length ? sorted.map(paint) : [h('div.empty-state', `${names.source} has nothing ${names.target} does not.`)]));
  return root;
}
