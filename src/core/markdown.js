// Markdown of an answer as DOM nodes, built element by element (the answer's text is never parsed as HTML):
// headings, paragraphs, lists, quotes, tables, rules, fenced code, inline code, bold, italics and web links.
// A file reference (src/main/mule/orders.xml:42, orders.xml:13,17) becomes a link when ref(text) knows the file.
// Text still arriving renders as it stands: an unclosed code block runs to the end.

import { h } from './dom.js';
import { highlightDataWeave, highlightXml } from './dataweave.js';

const LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)\s*(.*)$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const REF = /(?:[\w.-]+\/)*[\w-][\w.-]*\.(?:xml|dwl|ya?ml|properties|json|raml|csv|txt|java)(?::\d+(?:\s?[-–,]\s?\d+)*)?/g;
const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*(?!\s)([^\n]+?)\*\*|__(?!\s)([^\n]+?)__|(?<![\w*\\])\*(?![\s*])([^*\n]+?)\*(?![\w*])|(?<![\w_\\])_(?![\s_])([^_\n]+?)_(?![\w_])/g;

const escape = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const indentOf = (l) => /^\s*/.exec(l)[0].replace(/\t/g, '    ').length;

/**
 * @param {string} text
 * @param {{ref?: (text: string) => ({path: string, line: number} | null), onRef?: (r) => void, copy?: (text: string) => void,
 *   edit?: (path: string, body: string, closed: boolean) => Node}} [opts]
 * @returns {Node[]}
 */
export function renderMarkdown(text, opts = {}) {
  return blocks(String(text || '').replace(/\r\n?/g, '\n').split('\n'), opts);
}

function blocks(lines, opts) {
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    let m;
    if (!line.trim()) { i++; continue; }
    if ((m = FENCE.exec(line))) {
      const body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(m[1]); i++) body.push(lines[i]);
      const closed = i < lines.length;
      i++;
      const lang = m[2].toLowerCase();
      // a change to a file (edit block, see edits.js): the caller draws it, once it has arrived whole
      if (lang === 'edit' && opts.edit && m[3].trim()) out.push(opts.edit(m[3].trim(), body.join('\n'), closed));
      // a diagram, once it has arrived whole (before, its text)
      else if (lang === 'mermaid' && opts.diagram && closed) out.push(opts.diagram(body.join('\n'), () => codeBlock(body.join('\n'), lang, opts), opts.copy));
      else out.push(codeBlock(body.join('\n'), lang, opts));
    } else if ((m = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) {
      out.push(h(`div.md-h.md-h${Math.min(m[1].length, 3)}`, inline(m[2], opts)));
      i++;
    } else if (RULE.test(line)) {
      out.push(h('hr'));
      i++;
    } else if (/^\s{0,3}>/.test(line)) {
      const quoted = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]); i++) quoted.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
      out.push(h('blockquote', blocks(quoted, opts)));
    } else if (line.includes('|') && TABLE_SEP.test(lines[i + 1] || '')) {
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      const head = cells(line);
      out.push(h('div.md-table', h('table',
        h('thead', h('tr', head.map((c) => h('th', inline(c, opts))))),
        h('tbody', rows.map((r) => h('tr', head.map((_, k) => h('td', inline(r[k] || '', opts)))))))));
    } else if (LIST.test(line)) {
      i = list(lines, i, out, opts);
    } else {
      const para = [];
      for (; i < lines.length && lines[i].trim() && !startsBlock(lines, i); i++) para.push(lines[i].trim());
      out.push(h('p', inline(para.join('\n'), opts)));
    }
  }
  return out;
}

function startsBlock(lines, i) {
  const l = lines[i];
  return FENCE.test(l) || /^\s{0,3}(#{1,6})\s/.test(l) || RULE.test(l) || /^\s{0,3}>/.test(l) || LIST.test(l)
    || (l.includes('|') && TABLE_SEP.test(lines[i + 1] || ''));
}

function cells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
}

/** A list from lines[i]: its items, each with what is indented under it (more text, code, a nested list). */
function list(lines, i, out, opts) {
  const first = LIST.exec(lines[i]);
  const indent = indentOf(first[1]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  let cur = null;
  let width = 2;
  const sameList = (l) => {
    const m = LIST.exec(l);
    return m && indentOf(m[1]) <= indent + 1 && /\d/.test(m[2]) === ordered ? m : null;
  };
  while (i < lines.length) {
    const l = lines[i];
    const m = sameList(l);
    if (m) {
      cur = [m[3]];
      items.push(cur);
      width = indentOf(m[1]) + m[2].length + 1;
      i++;
    } else if (!l.trim()) {
      let j = i + 1;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j < lines.length && (sameList(lines[j]) || indentOf(lines[j]) > indent)) { cur.push(''); i++; } else break;
    } else if (indentOf(l) > indent) {
      cur.push(l.replace(new RegExp(`^ {0,${width}}`), ''));
      i++;
    } else if (!startsBlock(lines, i) && cur.at(-1)?.trim()) {
      cur.push(l.trim());   // a line that runs on from the item above
      i++;
    } else break;
  }
  const start = ordered ? parseInt(first[2], 10) : null;
  out.push(h(ordered ? 'ol' : 'ul', { start: start && start !== 1 ? start : null }, items.map((item) => {
    const body = blocks(item, opts);
    // a one-paragraph item is just its text
    return h('li', body.length === 1 && body[0].tagName === 'P' ? [...body[0].childNodes] : body);
  })));
  return i;
}

function codeBlock(code, lang, opts) {
  const html = /^(xml|html|mule)$/.test(lang) ? highlightXml(code)
    : /^(dw|dwl|dataweave|weave)$/.test(lang) ? highlightDataWeave(code) : escape(code);
  const copy = opts.copy && h('button.md-copy', { title: 'Copy', onclick: () => opts.copy(code) }, 'Copy');
  return h('div.md-code', copy, h('pre.code', h('code', { html })));
}

// each call scans with its own copy of a pattern: inline() calls itself (bold inside a link), and a shared global
// pattern would start the outer scan over
function inline(text, opts) {
  const out = [];
  let last = 0;
  const re = new RegExp(INLINE.source, 'g');
  for (let m; (m = re.exec(text));) {
    if (m.index > last) out.push(...plain(text.slice(last, m.index), opts));
    if (m[1]) {
      const c = m[2].replace(/^ (.*) $/, '$1');
      const r = opts.ref && fullRef(c) && opts.ref(c);
      out.push(r ? refLink(c, r, opts, 'code') : h('code', c));
    } else if (m[3]) {
      const url = m[4];
      out.push(/^https?:\/\//i.test(url) ? h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, inline(m[3], opts)) : inline(m[3], opts));
    } else if (m[5] || m[6]) {
      out.push(h('strong', inline(m[5] || m[6], opts)));
    } else {
      out.push(h('em', inline(m[7] || m[8], opts)));
    }
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(...plain(text.slice(last), opts));
  return out;
}

const fullRef = (s) => new RegExp(`^(?:${REF.source})$`).test(s.trim());

/** Text with its file references as links. */
function plain(text, opts) {
  if (!opts.ref) return [text];
  const out = [];
  let last = 0;
  const re = new RegExp(REF.source, 'g');
  for (let m; (m = re.exec(text));) {
    const r = opts.ref(m[0]);
    if (!r) continue;
    if (m.index > last) out.push(text.slice(last, m.index));
    out.push(refLink(m[0], r, opts));
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

function refLink(text, r, opts, tag) {
  const label = tag ? h(tag, text) : text;
  return h('a.md-ref', { title: `${r.path}${r.line ? `:${r.line}` : ''}`, onclick: (e) => { e.preventDefault(); opts.onRef?.(r); } }, label);
}
