// One DataWeave script through the history of the file it lives in: the commits on this branch that changed the
// script itself (not just something else in the file), each with the script as that commit left it.
// versions: adapter.versions(path) (see element-history.js).

import { parseXml } from './xml.js';
import { nodeKey } from './element-history.js';
import { scriptsOf } from './model.js';
import { unwrapExpression } from './dataweave.js';

const RES_DIR = 'src/main/resources/';

/** Where the script `s` of element `p` lives: {path} for a .dwl file, {path, key, label} for one written in the XML. */
export function scriptSource(p, s) {
  if (s.resource) return { path: RES_DIR + s.resource.replace(/^classpath:\/*/, ''), label: s.label };
  return p.file && p.node ? { path: p.file, key: nodeKey(p.node), label: s.label } : null;
}

/** The script in one version of its file, or null where it is absent. */
export function scriptIn(text, source) {
  if (!source.key) return text;
  try {
    const { root } = parseXml(text);
    let found = null;
    const visit = (n) => {
      if (found) return;
      if (nodeKey(n) === source.key) { found = n; return; }
      n.children.forEach(visit);
    };
    visit(root);
    if (!found) return null;
    const s = scriptsOf({ key: found.qname, kind: 'processor', node: found }).find((x) => x.label === source.label);
    return s?.code != null ? unwrapExpression(s.code) : null;
  } catch { return null; }   // a commit with broken XML
}

/** [{sha, short, subject, author, date, script}], newest first. */
export function scriptHistory(versions, source) {
  const at = (blob) => (blob && versions.texts[blob] != null ? scriptIn(versions.texts[blob], source) : null);
  const out = [];
  const seen = new Set();
  for (const c of [...versions.commits].sort((a, b) => new Date(b.date) - new Date(a.date))) {
    if (c.onHead === false || c.before === c.after) continue;
    const after = at(c.after);
    if (after == null || after === at(c.before)) continue;
    // a change merged in counts once
    if (seen.has(after)) continue;
    seen.add(after);
    out.push({ sha: c.sha, short: c.short || c.sha.slice(0, 7), subject: c.subject, author: c.author, date: c.date, script: after });
  }
  return out;
}

/** The element holding the script labelled `label` of processor node `p` (as scriptsOf() reads them). */
function scriptElement(p, label) {
  if (p.qname === 'ee:transform') {
    for (const group of p.children) {
      for (const t of group.local === 'message' || group.local === 'variables' ? group.children : [group]) {
        const l = t.local === 'set-payload' ? 'payload' : t.local === 'set-attributes' ? 'attributes' : t.local === 'set-variable' ? `vars.${t.attrs.variableName}` : null;
        if (l === label) return t;
      }
    }
    return null;
  }
  let hit = null;
  const visit = (n) => {
    for (const c of n.children) {
      if (hit) return;
      if (c.children.length) visit(c);
      else if (c.local === label && c.text.trim()) hit = c;
    }
  };
  visit(p);
  return hit;
}

const escapeText = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The file's text with its script (source: scriptSource()) replaced by `script`: {text} or {error}.
 * A .dwl file is the script; in the XML only the script's own text changes (its CDATA, or its escaped text),
 * so the rest of the file keeps its formatting.
 */
export function replaceScript(text, source, script) {
  if (!source.key) return { text: script };
  let root;
  try { ({ root } = parseXml(text)); } catch (e) { return { error: `The file does not parse: ${e.message}` }; }
  let found = null;
  const visit = (n) => {
    if (found) return;
    if (nodeKey(n) === source.key) { found = n; return; }
    n.children.forEach(visit);
  };
  visit(root);
  const el = found && scriptElement(found, source.label);
  if (!el) return { error: 'The script is not in the file any more.' };
  // the element's content: after its start tag (quotes may hold ">"), before its end tag
  let i = el.start;
  for (let q = null; i < el.end; i++) {
    const c = text[i];
    if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === '>') break;
  }
  const from = i + 1;
  const to = text.lastIndexOf('</', el.end - 1);
  const inner = text.slice(from, to);
  const wrapped = (s) => (el.text.trim().startsWith('#[') && el.text.trim().endsWith(']') ? `#[${s}]` : s);
  let next;
  const open = inner.indexOf('<![CDATA[');
  const close = inner.lastIndexOf(']]>');
  if (open >= 0 && close > open) {
    next = inner.slice(0, open + 9) + wrapped(script).replace(/]]>/g, ']]]]><![CDATA[>') + inner.slice(close);
  } else {
    const lead = /^\s*/.exec(inner)[0];
    const trail = /\s*$/.exec(inner.slice(lead.length))[0];
    next = lead + escapeText(wrapped(script)) + trail;
  }
  return { text: text.slice(0, from) + next + text.slice(to) };
}
