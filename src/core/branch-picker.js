// Lists you can type into: 80 branches or 300 commits do not fit a dropdown.

import { h } from './dom.js';

/**
 * The popover under `anchor`. rows: [{value, text (what typing matches), cells: [elements of the row]}], already in
 * order; first(q, row): true for rows to put first while typing. actions: ['Open', ...]: each row offers the others,
 * clicking a row takes the first. Resolves with {value, action}, or null.
 */
function picker(anchor, { rows, value, placeholder, empty, cls = '', first = null, actions = null, title = '', start = '', create = null }) {
  document.querySelector('.branch-pop')?.remove();
  return new Promise((resolve) => {
    const input = h('input.mono', { type: 'text', placeholder, spellcheck: 'false', autocomplete: 'off', value: start });
    const list = h('div.branch-list');
    const pop = h(`div.popover.branch-pop${cls}`, title ? h('div.branch-pop-title', title) : null, input, list);
    let shown = [];
    let active = 0;
    const done = (row, action = actions?.[0]) => { pop.remove(); document.removeEventListener('mousedown', away, true); resolve(row ? { value: row.value, action } : null); };
    const away = (e) => { if (!pop.contains(e.target) && e.target !== anchor) done(null); };
    const render = () => {
      const q = input.value.trim().toLowerCase();
      const words = q.split(/\s+/).filter(Boolean);
      // every word somewhere in the row
      shown = rows.filter((r) => words.every((w) => r.text.toLowerCase().includes(w)));
      if (q && first) shown.sort((a, b) => first(q, b) - first(q, a));
      // what is typed, as a row of its own (a new branch), first
      const made = create?.(input.value.trim());
      if (made) shown.unshift(made);
      else if (create && start && input.value === start) shown = rows;
      if (!q) active = Math.max(0, shown.findIndex((r) => r.value === value));
      active = Math.min(active, Math.max(0, shown.length - 1));
      list.replaceChildren(...shown.slice(0, 300).map((r, i) => h(`div.branch-item${i === active ? '.active' : ''}${r.value === value ? '.picked' : ''}`, {
        onmousemove: () => { if (active !== i) { active = i; mark(); } },
        onclick: () => done(r),
      }, ...r.cells, ...(actions || []).slice(1).map((a) => h('a.branch-action', { onclick: (e) => { e.stopPropagation(); done(r, a); } }, a)))),
      ...(shown.length ? [] : [h('div.muted.branch-empty', empty)]));
      list.children[active]?.scrollIntoView({ block: 'nearest' });
    };
    const mark = () => list.querySelectorAll('.branch-item').forEach((el, i) => el.classList.toggle('active', i === active));
    const move = (to) => { active = Math.max(0, Math.min(shown.length - 1, to)); mark(); list.children[active]?.scrollIntoView({ block: 'nearest' }); };
    input.oninput = () => { active = 0; render(); };
    input.onkeydown = (e) => {
      if (e.key === 'ArrowDown') { e.preventDefault(); move(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1); }
      else if (e.key === 'Enter' && shown[active]) { e.preventDefault(); done(shown[active]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
    };
    const r = anchor.getBoundingClientRect();
    pop.style.top = `${r.bottom + 4}px`;
    document.body.append(pop);
    pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - pop.offsetWidth - 8))}px`;
    render();
    // no room below (a button at the bottom of the screen): it opens upwards
    if (r.bottom + 4 + pop.offsetHeight > window.innerHeight - 8 && r.top > window.innerHeight / 2) {
      pop.style.top = '';
      pop.style.bottom = `${window.innerHeight - r.top + 4}px`;
    }
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);   // typing goes after "feature/"
    setTimeout(() => document.addEventListener('mousedown', away, true));
  });
}

/**
 * anchor: element to open under; {branches, current (checked out, or the page's: currentLabel says), value (picked now), exclude: names to leave out,
 * actions: ['Open', 'Compare with yours']: then each row offers them, clicking a row takes the first, and the result
 * is {branch, action}}
 */
export async function pickBranch(anchor, { branches, current = '', value = '', exclude = [], actions = null, currentLabel = 'checked out' }) {
  const rows = branches.filter((b) => !exclude.includes(b)).map((b) => ({
    value: b, text: b, cells: [h('span.branch-item-name', b), b === current ? h('span.muted', currentLabel) : null],
  }));
  // names that start with what is typed first
  const first = (q, r) => r.value.toLowerCase().replace(/^origin\//, '').startsWith(q);
  const r = await picker(anchor, { rows, value, placeholder: 'Find a branch', empty: 'No branch matches. Is it fetched?', first, actions });
  if (!r) return null;
  return actions ? { branch: r.value, action: r.action } : r.value;
}

/**
 * Where changes go when the branch shown is a stable one (main, qa, ...), which they never go to: a new branch (typed;
 * from: the branch it starts from) or one of `branches` (feature branches). Resolves with {branch, isNew}, or null.
 */
export async function pickWorkBranch(anchor, { stable, branches, suggest = 'feature/', valid, exists }) {
  const rows = branches.map((b) => ({ value: b, text: b, cells: [h('span.branch-item-name', b)] }));
  const create = (name) => (name && valid(name) && !exists(name) ? {
    value: name, isNew: true, text: name,
    cells: [h('span.branch-item-name', name), h('span.muted', `new, from ${stable}`)],
  } : null);
  const r = await picker(anchor, {
    rows, value: '', start: suggest, create, cls: '.work-pop',
    title: `${stable} is a stable branch: changes go to a feature branch. Type a new one, or pick one.`,
    placeholder: 'feature/my-change', empty: 'Type a name for a new branch.',
  });
  if (!r) return null;
  return { branch: r.value, isNew: !exists(r.value) };
}

/**
 * anchor: element to open under; items: [{value, label, sha?, author?, date?}] in the list's order (comparisons first,
 * then commits, newest first); value: the one shown. Typing matches the message, hash, author and date. Resolves with
 * the value, or null.
 */
export async function pickCommit(anchor, { items, value }) {
  const day = (d) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const rows = items.map((c) => ({
    value: c.value,
    text: [c.label, c.sha, c.author, day(c.date)].filter(Boolean).join(' '),
    cells: c.sha
      ? [h('span.branch-item-name.commit-item-name', h('span.muted.commit-sha', c.sha.slice(0, 7)), ' ', c.label), h('span.muted', [c.author, day(c.date)].filter(Boolean).join(' · '))]
      : [h('span.branch-item-name', c.label)],
  }));
  const r = await picker(anchor, { rows, value, placeholder: 'Find a commit: message, hash, author or date', empty: 'No commit matches.', cls: '.commit-pop' });
  return r?.value ?? null;
}

/**
 * anchor: element to open under; paths: the project's files; extra: [{value, label}] rows first (actions such as
 * "a file from this computer"). Typing matches the path, names that start with it first. Resolves with the value, or null.
 */
export async function pickFile(anchor, { paths, extra = [] }) {
  const rows = [
    ...extra.map((x) => ({ value: x.value, text: x.label, cells: [h('span.branch-item-name', x.label)] })),
    ...paths.map((p) => {
      const cut = p.lastIndexOf('/');
      return { value: p, text: p, cells: [h('span.branch-item-name', p.slice(cut + 1)), h('span.muted.file-item-dir', p.slice(0, cut))] };
    }),
  ];
  const first = (q, r) => r.value.split('/').pop().toLowerCase().startsWith(q);
  const r = await picker(anchor, { rows, placeholder: 'Find a file', empty: 'No file matches.', first, cls: '.file-pop' });
  return r?.value ?? null;
}

/** anchor: element to open under; names: the owner's repositories. Resolves with the name picked, or null. */
export async function pickRepo(anchor, { names }) {
  const rows = names.map((n) => ({ value: n, text: n, cells: [h('span.branch-item-name', n)] }));
  const first = (q, r) => r.value.toLowerCase().startsWith(q);
  const r = await picker(anchor, { rows, placeholder: 'Find a repository', empty: 'No repository matches.', first, cls: '.file-pop' });
  return r?.value ?? null;
}
