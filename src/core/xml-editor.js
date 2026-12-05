// The XML pane as an editor: a textarea over the highlighted text (the same font, so they line up), with
// - suggestions as you type, from the project itself (its elements and their attributes, configurations, flows,
//   property keys) and the connector catalog for the namespaces the file declares: Enter or Tab takes one;
// - optionally, an AI suggestion where you stop typing at the end of a line, shown as grey text: Tab takes it.
// The editor only edits; app.js keeps the text (when it parses) as a change of the branch, and draws it.

import { h } from './dom.js';
import { highlightXml } from './dataweave.js';

const CORE = ['flow', 'sub-flow', 'flow-ref', 'logger', 'set-payload', 'set-variable', 'remove-variable', 'choice', 'when', 'otherwise',
  'try', 'foreach', 'parallel-foreach', 'scatter-gather', 'route', 'first-successful', 'round-robin', 'until-successful', 'async',
  'raise-error', 'error-handler', 'on-error-propagate', 'on-error-continue', 'configuration-properties', 'global-property',
  'scheduler', 'scheduling-strategy', 'fixed-frequency', 'cron', 'ee:transform', 'ee:message', 'ee:set-payload', 'ee:variables',
  'ee:set-variable', 'ee:cache', 'object-to-string-transformer'];
const ATTRS = ['doc:name', 'doc:id', 'name', 'config-ref', 'message', 'level', 'value', 'variableName', 'path', 'method', 'target',
  'targetValue', 'type', 'when', 'expression', 'collection', 'maxConcurrency', 'file', 'key', 'doc:description'];

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * What to suggest for the text before the caret. data: {elements, attributes(qname) -> [names], configs, flows,
 * properties}. -> {from (where the word being replaced starts), items: [{label, insert, hint?}]} | null.
 * An insert may hold '|': where the caret goes.
 */
export function suggestFor(before, data, { after = '', force = false } = {}) {
  // inside a comment or a DataWeave script (CDATA): text, not markup
  if (before.lastIndexOf('<![CDATA[') > before.lastIndexOf(']]>') || before.lastIndexOf('<!--') > before.lastIndexOf('-->')) return null;
  // a property key: ${par (its closing brace added unless one follows)
  const prop = /\$\{([\w.\-]*)$/.exec(before);
  const closed = /^[\w.\-]*\}/.test(after);
  if (prop) return pick(before.length - prop[1].length, prop[1], data.properties.map((k) => ({ label: k, insert: closed ? k : `${k}}`, hint: 'property' })));
  const lt = before.lastIndexOf('<');
  // a > inside a value (expression="#[a > 1]") does not end the tag
  if (lt < 0 || before.slice(lt).replace(/"[^"]*"|'[^']*'/g, '').includes('>')) return null;
  const tag = before.slice(lt + 1);
  // the element's name: <logg
  const name = /^([\w:.-]*)$/.exec(tag);
  if (name) return pick(lt + 1, name[1], data.elements.map((e) => ({ label: e, insert: e })));
  if (tag.startsWith('/') || tag.startsWith('!') || tag.startsWith('?')) return null;
  const qname = /^([\w:.-]+)/.exec(tag)?.[1] || '';
  // inside a value: config-ref="Htt, <flow-ref name="cre
  const value = /([\w:.-]+)\s*=\s*"([^"]*)$/.exec(tag);
  if (value) {
    const [, attr, typed] = value;
    const from = before.length - typed.length;
    if (attr === 'config-ref') return pick(from, typed, data.configs.map((c) => ({ label: c, insert: c, hint: 'configuration' })));
    if (attr === 'name' && qname === 'flow-ref') return pick(from, typed, data.flows.map((f) => ({ label: f, insert: f, hint: 'flow' })));
    return null;
  }
  // an attribute's name, after a space and outside any value
  const quotes = (tag.match(/"/g) || []).length;
  const attr = /\s([\w:.-]*)$/.exec(tag);
  // after a bare space only when asked (Ctrl+Space): else Enter there would take the first attribute
  if (attr && quotes % 2 === 0 && (attr[1] || force)) {
    const present = new Set([...tag.matchAll(/([\w:.-]+)\s*=/g)].map((m) => m[1]));
    const names = [...new Set([...data.attributes(qname), ...ATTRS])].filter((a) => !present.has(a));
    return pick(before.length - attr[1].length, attr[1], names.map((a) => ({ label: a, insert: `${a}="|"` })));
  }
  return null;
}

function pick(from, typed, items) {
  const q = typed.toLowerCase();
  const hits = items.filter((i) => i.label.toLowerCase().includes(q) && i.label !== typed);
  // nothing typed: in the order given (an element's own attributes first); else names that start with it first
  if (q) hits.sort((a, b) => (b.label.toLowerCase().startsWith(q) - a.label.toLowerCase().startsWith(q)) || a.label.length - b.label.length || a.label.localeCompare(b.label));
  return hits.length ? { from, items: hits.slice(0, 50) } : null;
}

/** The element names for a file: the core ones, those the project uses, and the catalog's for each namespace it declares. */
export function elementNames(text, catalog, used = []) {
  const out = new Set([...CORE, ...used]);
  const root = /<mule\b[^>]*>/.exec(text)?.[0] || '';
  for (const [, prefix, ns] of root.matchAll(/xmlns:([\w.-]+)\s*=\s*"([^"]*)"/g)) {
    const entry = Object.values(catalog).find((e) => e.namespace === ns);
    if (!entry) continue;
    for (const n of [...(entry.operations || []), ...(entry.sources || []), ...(entry.configs || [])]) out.add(`${prefix}:${n}`);
  }
  return [...out].sort();
}

/**
 * opts: {text, data (suggestFor's), onInput(text), ai?: {on() -> bool, toggle(on), suggest(before, after, signal) -> Promise<text>},
 *   onDone(), state (the line under the bar: where changes go)}
 * -> {el, focus(), setError(message | null), setState(text), value()}
 */
export function xmlEditor(opts) {
  const input = h('textarea.xml-edit-input.mono', { spellcheck: 'false', autocapitalize: 'off', autocomplete: 'off', wrap: 'off', 'aria-label': 'XML' });
  input.value = opts.text;
  const back = h('pre.xml-edit-back.mono', { 'aria-hidden': 'true' });
  const pop = h('div.xml-suggest', { hidden: true, role: 'listbox' });
  const state = h('span.muted.xml-edit-state', opts.state || '');
  const error = h('span.xml-edit-error', { hidden: true });
  const thinking = h('span.muted.xml-edit-thinking', { hidden: true }, 'Thinking…');
  const aiBox = opts.ai && h('input', { type: 'checkbox', checked: opts.ai.on() });
  const aiLabel = opts.ai && h('label.xml-edit-ai', { title: 'Suggestions from Claude Code or Codex where you stop typing at the end of a line (uses your plan). Tab takes one.' },
    aiBox, 'AI suggestions');
  const done = h('button', { onclick: () => opts.onDone() }, 'Done');
  const bar = h('div.xml-edit-bar', state, error, h('span.spacer'), thinking, aiLabel, done);
  const box = h('div.xml-edit-box', back, input, pop);
  const el = h('div.xml-edit', bar, box);
  const unit = /\n\t+</.test(opts.text) ? '\t' : (/\n( {4})</.test(opts.text) && !/\n {2}<[^/]/.test(opts.text) ? '    ' : '  ');

  let ghost = '';          // the AI's suggestion, shown at the caret
  let ghostAt = -1;
  let list = null;         // {from, items, active}
  let timer = 0;
  let asking = null;       // AbortController of the AI request in flight

  function paint() {
    const v = input.value;
    const html = ghost && ghostAt === input.selectionStart
      ? `${highlightXml(v.slice(0, ghostAt))}<span class="xml-ghost">${esc(ghost)}</span>${highlightXml(v.slice(ghostAt))}`
      : highlightXml(v);
    back.innerHTML = `${html}\n `;
    sync();
  }
  function sync() {
    // the textarea's own scrollbars (classic ones take room): the layer behind leaves the same room, or the caret drifts
    const gutterX = input.offsetWidth - input.clientWidth;
    const gutterY = input.offsetHeight - input.clientHeight;
    if (gutterX !== sync.x || gutterY !== sync.y) {
      sync.x = gutterX;
      sync.y = gutterY;
      back.style.paddingRight = `calc(14px + ${gutterX}px)`;
      back.style.paddingBottom = `calc(8px + ${gutterY}px)`;
    }
    back.scrollTop = input.scrollTop;
    back.scrollLeft = input.scrollLeft;
  }
  // typing paints once a frame: a 5,000-line file is highlighted whole, so not on every key of a fast burst
  let frame = 0;
  const paintSoon = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint(); }); };

  // where the caret is drawn, in the box: lines and columns of a fixed-width font
  let cell = null;
  function caretXY(at) {
    if (!cell) {
      const probe = h('span.mono', { style: 'position:absolute; visibility:hidden; white-space:pre' }, 'M'.repeat(40));
      box.append(probe);
      const r = probe.getBoundingClientRect();
      cell = { w: r.width / 40, h: parseFloat(getComputedStyle(input).lineHeight) || r.height };
      probe.remove();
    }
    const before = input.value.slice(0, at);
    const line = before.split('\n').length - 1;
    // columns with tab stops every 4
    let col = 0;
    for (const ch of before.slice(before.lastIndexOf('\n') + 1)) col = ch === '\t' ? col + 4 - (col % 4) : col + 1;
    const cs = getComputedStyle(input);
    return { x: parseFloat(cs.paddingLeft) + col * cell.w - input.scrollLeft, y: parseFloat(cs.paddingTop) + (line + 1) * cell.h - input.scrollTop };
  }

  function showList() {
    if (!list) { pop.hidden = true; return; }
    pop.replaceChildren(...list.items.map((it, i) => h(`div.xml-suggest-item${i === list.active ? '.active' : ''}`, {
      role: 'option',
      onmousedown: (e) => { e.preventDefault(); list.active = i; take(); },
    }, h('span', it.label), it.hint ? h('span.muted', it.hint) : null)));
    const { x, y } = caretXY(list.from);
    pop.hidden = false;
    pop.style.left = `${Math.max(0, Math.min(x, box.clientWidth - pop.offsetWidth - 4))}px`;
    pop.style.top = `${y + 2}px`;
    pop.children[list.active]?.scrollIntoView({ block: 'nearest' });
  }
  function suggest(force = false) {
    const at = input.selectionStart;
    if (at !== input.selectionEnd) { list = null; return showList(); }
    const r = suggestFor(input.value.slice(0, at), opts.data(), { after: input.value.slice(at, at + 200), force });
    list = r ? { ...r, active: 0 } : null;
    showList();
  }
  // insert at the caret, undoable (execCommand keeps the textarea's own undo history)
  // caret: where the caret goes in text (a list item's '|'), else after it
  function insert(text, from = input.selectionStart, to = input.selectionEnd, caret = -1) {
    input.focus();
    input.setSelectionRange(from, to);
    const plain = text;
    inserting = true;
    const native = document.execCommand('insertText', false, plain);
    inserting = false;
    if (!native) input.setRangeText(plain, from, to, 'end');
    if (caret >= 0) input.setSelectionRange(from + caret, from + caret);
    if (!native) changed();
    // inside the quotes of an attribute just added, its values: config-ref="|"
    if (caret >= 0) suggest();
  }
  let inserting = false;
  function take() {
    const it = list.items[list.active];
    const { from } = list;
    list = null;
    showList();
    const at = input.selectionStart;
    if (at < from) return;   // the caret left the word (Home, a click): nothing taken
    const caret = it.insert.indexOf('|');
    insert(it.insert.replace('|', ''), from, at, caret);
  }

  function changed() {
    ghost = '';
    paintSoon();
    opts.onInput(input.value);
    askLater();
  }

  function askLater() {
    clearTimeout(timer);
    asking?.abort();
    asking = null;
    thinking.hidden = true;
    if (!opts.ai?.on()) return;
    timer = setTimeout(async () => {
      const at = input.selectionStart;
      const v = input.value;
      const lineEnd = v.indexOf('\n', at);
      // at the end of a line, nothing selected, no list open
      if (at !== input.selectionEnd || v.slice(at, lineEnd < 0 ? v.length : lineEnd).trim() || list || document.activeElement !== input) return;
      const ctrl = new AbortController();
      asking = ctrl;
      thinking.hidden = false;
      let text = '';
      try { text = await opts.ai.suggest(v.slice(0, at), v.slice(at), ctrl.signal); } catch { text = ''; }
      if (asking !== ctrl) return;
      asking = null;
      thinking.hidden = true;
      if (!text || input.value !== v || input.selectionStart !== at) return;
      ghost = text;
      ghostAt = at;
      paint();
    }, 900);
  }

  input.addEventListener('input', () => { changed(); if (!inserting) suggest(); });
  input.addEventListener('scroll', () => { sync(); if (list) showList(); }, { passive: true });
  input.addEventListener('click', () => { list = null; showList(); if (ghost) { ghost = ''; paint(); } });
  input.addEventListener('blur', () => { list = null; showList(); });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;   // an input method's own Enter and arrows
    if (list) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        list.active = (list.active + (e.key === 'ArrowDown' ? 1 : -1) + list.items.length) % list.items.length;
        return showList();
      }
      if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return take(); }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); list = null; return showList(); }
    }
    if (e.key === 'Tab' && !e.shiftKey && ghost && ghostAt === input.selectionStart) {
      e.preventDefault();
      const g = ghost;
      ghost = '';
      return insert(g);
    }
    if (e.key === 'Escape' && ghost) { e.preventDefault(); e.stopPropagation(); ghost = ''; return paint(); }
    if (e.key === 'Tab' && !e.metaKey && !e.ctrlKey) { e.preventDefault(); return indent(e.shiftKey); }
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      // the line's indentation, one more after an opening tag
      e.preventDefault();
      const at = input.selectionStart;
      const v = input.value;
      const line = v.slice(v.lastIndexOf('\n', at - 1) + 1, at);
      let ind = /^[ \t]*/.exec(line)[0];
      if (/<[\w:.-][^>]*[^/]>\s*$/.test(line) && !/<\/[^>]+>\s*$/.test(line)) ind += unit;
      return insert(`\n${ind}`);
    }
    if (e.key === ' ' && (e.ctrlKey || e.altKey)) { e.preventDefault(); suggest(true); }   // Alt+Space too: Ctrl+Space is macOS's input switch
  });
  // the caret moved by keys or the mouse: a list or a ghost for where it was goes
  const moved = () => {
    if (document.activeElement !== input) return;
    const at = input.selectionStart;
    if (list && (at < list.from || at !== input.selectionEnd || /[\s<>"]/.test(input.value.slice(list.from, at)))) { list = null; showList(); }
    if ((ghost || asking) && at !== ghostAt) { ghost = ''; ghostAt = -1; asking?.abort(); asking = null; thinking.hidden = true; paint(); }
  };
  document.addEventListener('selectionchange', moved);

  /** Tab on a selection of lines: each indented one more; Shift+Tab: one less. Without one, Tab is an indent. */
  function indent(out) {
    const v = input.value;
    const s0 = input.selectionStart;
    const s1 = input.selectionEnd;
    if (s0 === s1 && !out) return insert(unit);
    const from = v.lastIndexOf('\n', s0 - 1) + 1;
    const to = s1 > s0 && v[s1 - 1] === '\n' ? s1 - 1 : (v.indexOf('\n', s1) < 0 ? v.length : v.indexOf('\n', s1));
    const lines = v.slice(from, to).split('\n');
    const next = lines.map((l) => (out ? l.replace(new RegExp(`^(${unit === '\t' ? '\\t' : ` {1,${unit.length}}`}|\\t)`), '') : (l ? unit + l : l))).join('\n');
    insert(next, from, to);
    input.setSelectionRange(from, from + next.length);
  }
  aiBox?.addEventListener('change', () => { opts.ai.toggle(aiBox.checked); if (!aiBox.checked) { ghost = ''; paint(); asking?.abort(); thinking.hidden = true; } });
  paint();

  return {
    el,
    focus: () => input.focus(),
    value: () => input.value,
    setError(message) { error.hidden = !message; error.textContent = message || ''; },
    setState(text) { state.textContent = text; },
    /** The text as the store has it now (another feature changed the file): the caret stays where it can. */
    setText(text) {
      if (text === input.value) return;
      const at = Math.min(input.selectionStart, text.length);
      input.value = text;
      input.setSelectionRange(at, at);
      ghost = '';
      paint();
    },
    /** Gone: no request left running, no timer, no listener. */
    destroy() {
      clearTimeout(timer);
      asking?.abort();
      document.removeEventListener('selectionchange', moved);
    },
  };
}
