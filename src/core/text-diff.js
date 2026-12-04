// Changes as text, convenient however large: an index of the files (filter, counts, click to jump) beside the
// diffs, each built only when it scrolls near the screen, long ones cut to their first lines until asked for more,
// any one folded by clicking its header.

import { h } from './dom.js';
import { unifiedDiff } from './edits.js';

const CUT = 400;          // diff lines shown of one file before "show the rest"
const NEAR = '1200px';    // how far below the screen a file's diff is built ahead

/** A file's diff lines as shown (no headers; a "no newline" note only under a changed line) and its counts. */
function linesOf(path, before, after) {
  const lines = unifiedDiff(path, before, after).split('\n')
    .filter((l, i, all) => l && !/^(diff |--- |\+\+\+ |new file|deleted file)/.test(l) && (l[0] !== '\\' || /^[+-]/.test(all[i - 1])));
  // nothing above the first change: no "⋯" there
  if (/^@@ -[01],\d+ \+[01],/.test(lines[0] || '')) lines.shift();
  return { lines, add: lines.filter((l) => l[0] === '+').length, del: lines.filter((l) => l[0] === '-').length };
}

// "\ No newline at end of file": what tells a line from the same line with a line break after it
const row = (l) => (l[0] === '\\' ? h('div.eol-note', 'No newline at end of file')
  : h(`div${l[0] === '+' ? '.add' : l[0] === '-' ? '.del' : l[0] === '@' ? '.at' : ''}`, l[0] === '@' ? '⋯' : l));

/**
 * files: [{path, before, after, actions?: [elements]}] (text, null where absent); head: elements over the diffs;
 * onOpen(path): the path's link.
 */
export function renderTextDiff({ files, head = [], onOpen }) {
  const items = files.map((f) => ({ ...f, ...linesOf(f.path, f.before, f.after) }))
    .sort((x, y) => x.path.localeCompare(y.path, undefined, { numeric: true }));
  const sections = new Map();
  const links = new Map();
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting) { build(e.target); observer.unobserve(e.target); } }, { rootMargin: `${NEAR} 0px` })
    : null;

  function build(section) {
    const it = section._item;
    if (section._built) return;
    section._built = true;
    const body = h('pre.ask-edit-diff.merge-body');
    const shown = it.lines.slice(0, CUT);
    body.append(...shown.map(row));
    if (it.lines.length > CUT) {
      const more = h('button.text-diff-more', `Show the other ${it.lines.length - CUT} lines`);
      more.onclick = () => { more.replaceWith(...it.lines.slice(CUT).map(row)); };
      body.append(more);
    }
    section.querySelector('.text-diff-slot').replaceWith(body);
  }

  const badge = (it) => h('span.merge-badge', it.before == null ? 'new' : it.after == null ? 'deleted' : `+${it.add} −${it.del}`);
  for (const it of items) {
    const slot = h('div.text-diff-slot', { style: `height:${Math.min(it.lines.length, CUT) * 19 + 8}px` });
    const fold = h('button.text-diff-fold', { title: 'Fold or unfold', 'aria-label': 'Fold' });
    const section = h('section.merge-file.text-diff-file',
      h('div.merge-file-head',
        fold,
        h('button.link.mono', { onclick: () => onOpen?.(it.path), title: 'Open it' }, it.path),
        badge(it),
        h('span.spacer'), ...(it.actions || [])),
      slot);
    fold.onclick = () => { section.classList.toggle('folded'); if (!section.classList.contains('folded')) build(section); };
    section._item = it;
    sections.set(it.path, section);
    if (observer) observer.observe(section); else build(section);
  }

  // the index: every file, filtered by what is typed, the one in view marked
  const filter = h('input.text-diff-filter', { type: 'search', placeholder: 'Filter files', spellcheck: 'false', 'aria-label': 'Filter files' });
  const list = h('div.text-diff-list');
  for (const it of items) {
    const name = it.path.split('/').pop();
    const dir = it.path.slice(0, -name.length);
    const link = h('button.text-diff-link', { title: it.path },
      h('span.text-diff-name', name, dir ? h('span.muted', ` ${dir.replace(/\/$/, '')}`) : null),
      h('span.text-diff-count', it.before == null ? 'new' : it.after == null ? 'deleted' : [h('span.add', `+${it.add}`), ' ', h('span.del', `−${it.del}`)]));
    link.onclick = () => {
      const s = sections.get(it.path);
      s.classList.remove('folded');
      build(s);
      s.scrollIntoView({ block: 'start' });
    };
    links.set(it.path, link);
    list.append(link);
  }
  filter.oninput = () => {
    const q = filter.value.trim().toLowerCase();
    for (const it of items) {
      const hit = !q || it.path.toLowerCase().includes(q);
      links.get(it.path).hidden = !hit;
      sections.get(it.path).hidden = !hit;
    }
  };
  const totals = items.reduce((t, it) => ({ add: t.add + it.add, del: t.del + it.del }), { add: 0, del: 0 });
  // on a narrow screen the index is a bar over the diffs: its count opens the list
  const nav = h('nav.text-diff-index',
    h('button.text-diff-total', { title: 'The files', onclick: () => nav.classList.toggle('open') },
      `${items.length} ${items.length === 1 ? 'file' : 'files'}`, ' ', h('span.add', `+${totals.add}`), ' ', h('span.del', `−${totals.del}`)),
    items.length > 6 ? filter : null, list);
  list.addEventListener('click', () => nav.classList.remove('open'));

  // the file in view is marked in the index
  if (typeof IntersectionObserver === 'function') {
    const seen = new IntersectionObserver((entries) => {
      for (const e of entries) links.get(e.target._item.path)?.classList.toggle('in-view', e.isIntersecting);
      // the index follows: the first file in view stays in sight in it (only the list scrolls)
      const first = list.querySelector('.in-view');
      if (!first) return;
      const top = first.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
      if (top < list.scrollTop || top + first.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - list.clientHeight / 3;
    });
    for (const s of sections.values()) seen.observe(s);
  }

  const main = h('div.text-diff-main', ...head, ...sections.values());
  // one file needs no index
  return items.length > 1 ? h('div.text-diff', nav, main) : h('div.text-diff.single', main);
}
