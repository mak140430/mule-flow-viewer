// The Connectors panel: every connector of the catalog, its operations and sources, to drag onto the canvas (app.js
// takes the drop: src/core/connectors.js makes the edits). Closed until opened from the toolbar.

import { h } from './dom.js';
import { TEST_ONLY } from './connectors.js';

export const DRAG_TYPE = 'application/x-mfv-connector';

/**
 * catalog: {prefix: entry}; icons: {url(key)}; onClose(); used: Set of prefixes the project already uses (listed first).
 * -> {el, refresh(used)}
 */
export function createConnectorPanel({ catalog, icons, onClose }) {
  // MUnit's modules are for tests (src/test), not for a flow
  const entries = Object.values(catalog).filter((e) => e.prefix && (e.operations?.length || e.sources?.length) && !TEST_ONLY.test(e.prefix))
    .sort((a, b) => a.name.localeCompare(b.name));
  let used = new Set();
  const open = new Set();      // the connectors expanded
  const shut = new Set();      // collapsed while a search would show them open
  const search = h('input.mono', { type: 'text', placeholder: 'Find a connector or operation', spellcheck: 'false', 'aria-label': 'Find a connector or operation' });
  const list = h('div.conn-list');
  const wide = h('button.icon-btn', { title: 'Wider', 'aria-label': 'Wider', onclick: () => {
    el.classList.toggle('wide');
    el.parentElement?.classList.toggle('conn-wide', el.classList.contains('wide'));
    wide.title = el.classList.contains('wide') ? 'Narrower' : 'Wider';
  } }, '⇔');
  const el = h('aside.conn-panel', { 'aria-label': 'Connectors' },
    h('div.conn-head', h('strong', 'Connectors'), h('span.spacer'), wide,
      h('button.icon-btn', { title: 'Close', 'aria-label': 'Close', onclick: () => onClose() }, '×')),
    search,
    h('p.muted.conn-hint', 'Drag an operation onto a step or a flow; a source onto the canvas starts a flow.'),
    list);

  const op = (entry, name, kind) => h('div.conn-op', {
    draggable: 'true',
    title: kind === 'source' ? `${entry.prefix}:${name}: drop on the canvas for a new flow` : `${entry.prefix}:${name}: drop after a step, or on a flow`,
    ondragstart: (e) => {
      e.dataTransfer.setData(DRAG_TYPE, JSON.stringify({ prefix: entry.prefix, op: name, kind }));
      e.dataTransfer.setData('text/plain', `<${entry.prefix}:${name}/>`);
      e.dataTransfer.effectAllowed = 'copy';
      document.body.classList.add(kind === 'source' ? 'dragging-source' : 'dragging-op');
    },
    ondragend: () => document.body.classList.remove('dragging-source', 'dragging-op'),
  }, h('img', { src: icons.url(`${entry.prefix}:${name}`), alt: '' }), h('span', name), kind === 'source' ? h('span.chip', 'source') : null);

  function render() {
    // "http:request" as the drag text shows it: the connector, then its operation
    let q = search.value.trim().toLowerCase();
    let only = null;
    const colon = /^([\w.-]+):(.*)$/.exec(q);
    if (colon) { only = colon[1]; q = colon[2]; }
    const rows = [];
    const shown = entries
      .map((e) => {
        if (only && e.prefix.toLowerCase() !== only) return { show: false };
        const hit = !q || (!only && (e.name.toLowerCase().includes(q) || e.prefix.toLowerCase().includes(q)));
        const ops = (e.operations || []).filter((o) => hit || o.includes(q));
        const srcs = (e.sources || []).filter((o) => hit || o.includes(q));
        return { e, ops, srcs, show: hit || ops.length || srcs.length };
      })
      .filter((x) => x.show)
      .sort((a, b) => (used.has(b.e.prefix) - used.has(a.e.prefix)) || a.e.name.localeCompare(b.e.name));
    for (const { e, ops, srcs } of shown.slice(0, 300)) {
      const expanded = open.has(e.prefix) || ((q || only) && (ops.length + srcs.length) <= 12 && !shut.has(e.prefix));
      rows.push(h(`div.conn-item${expanded ? '.open' : ''}`,
        h('button.conn-name', { 'aria-expanded': String(!!expanded), onclick: () => {
          if (expanded) { open.delete(e.prefix); shut.add(e.prefix); } else { open.add(e.prefix); shut.delete(e.prefix); }
          render();
        } },
          h('img', { src: icons.url(`${e.prefix}:config`), alt: '' }), h('span', e.name), used.has(e.prefix) ? h('span.chip', 'in use') : null),
        expanded ? h('div.conn-ops', srcs.map((s) => op(e, s, 'source')), ops.map((o) => op(e, o, 'operation'))) : null));
    }
    list.replaceChildren(...(rows.length ? rows : [h('p.muted.conn-empty', 'No connector matches.')]));
  }
  search.addEventListener('input', () => { shut.clear(); render(); });
  render();
  return {
    el,
    refresh(u) { used = u || new Set(); render(); },
    focus: () => search.focus(),
  };
}
