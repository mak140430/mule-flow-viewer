// Chores across the owner's apps, asked for in Ask like a branch task: "bump http connector to latest in all apps",
// "add a correlation-ID logger to every flow in all apps". The same plain edit in each app (no model), shown per
// repository as a diff, each pushed to a new branch of its own repository only when its Push is clicked.

import { compareVersions } from '../adapters/git-host.js';
import { locateElement } from './edits.js';
import { dependencyOf } from './connectors.js';

const ALL = /\b(?:in|across|for|to)\s+(?:all|every|each)\s+(?:of\s+(?:the|our|my)\s+)?(?:apps?|applications?|repos?|repositories|projects?|services?)\b/i;
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mask = (text) => text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));

/** A catalog connector named in words: its prefix, name ("http", "HTTP connector", "Database"), or artifact id. */
function connectorNamed(words, catalog) {
  const w = words.toLowerCase().replace(/(^|\s)(?:the|connector|module|dependency|plugin|version)(?=\s|$)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!w) return null;
  const list = Object.values(catalog.connectors || catalog).filter((c) => c.artifact);
  const id = (c) => dependencyOf(c).artifactId.toLowerCase();
  return list.find((c) => c.prefix.toLowerCase() === w) || list.find((c) => (c.name || '').toLowerCase() === w)
    || list.find((c) => id(c) === w) || list.find((c) => id(c) === `mule-${w}-connector`) || null;
}

/**
 * A chore in a sentence, or null. -> {chore: 'bump', artifactId, label, version} | {chore: 'correlation-logger'},
 * with all: whether every app of the owner is meant (else this one).
 */
export function parseChore(text, catalog) {
  const t = String(text || '').trim();
  if (!t || t.length > 300 || /^(how|what|which|why|where|when|who|is|are|does|do|did|should|can|could)\b/i.test(t) || t.endsWith('?')) return null;
  const all = ALL.test(t);
  const rest = t.replace(ALL, ' ').replace(/\s+/g, ' ').trim();
  const bump = /^(?:please\s+)?(?:bump|upgrade|update)\s+(.+?)(?:\s+(?:to|→)\s+(latest|the latest(?: version)?|v?\d[\w.-]*))?\.?$/i.exec(rest);
  if (bump) {
    const entry = connectorNamed(bump[1], catalog);
    if (!entry) return null;
    const asked = bump[2] && !/latest/i.test(bump[2]) ? bump[2].replace(/^v/, '') : null;
    return { chore: 'bump', artifactId: dependencyOf(entry).artifactId, label: entry.name || entry.prefix, version: asked || entry.version, latest: !asked, all };
  }
  if (/^(?:please\s+)?add\b/i.test(rest) && /\bcorrelation[\s_-]?ids?\b/i.test(rest) && /\blog(?:ger|ging)?\b/i.test(rest) && /\b(?:every|each|all)\s+flows?\b/i.test(rest)) {
    return { chore: 'correlation-logger', all };
  }
  return null;
}

/** What a chore does, in a line. */
export const describeChore = (c) => (c.chore === 'bump'
  ? `${c.label} to ${c.version}${c.latest ? ' (the latest known here)' : ''} in the pom`
  : 'a logger of the correlation ID as the first step of every flow with a source');

/** A branch name for the chore. */
export const choreBranch = (c) => (c.chore === 'bump' ? `chore/bump-${c.artifactId.replace(/^mule-|-connector$/g, '')}-${c.version}` : 'chore/correlation-id-logger');

/**
 * The pom with the dependency at `version` (its <version>, or the property it names), where it is used and older.
 * -> {text, from} | {skip: why}
 */
export function bumpPom(pom, artifactId, version) {
  const masked = mask(pom);
  const deps = [...masked.matchAll(/<dependency>[\s\S]*?<\/dependency>/g)].filter((m) => new RegExp(`<artifactId>\\s*${reEsc(artifactId)}\\s*</artifactId>`).test(m[0]));
  if (!deps.length) return { skip: `does not use ${artifactId}` };
  let out = pom;
  let from = null;
  const edits = [];   // [start, end, text], applied from the end
  for (const m of deps) {
    const v = /<version>\s*([^<\s]+)\s*<\/version>/.exec(m[0]);
    if (!v) continue;   // the version comes from a parent or a BOM
    const at = m.index + v.index + v[0].indexOf(v[1]);
    let current = v[1];
    let place = [at, at + v[1].length];
    const prop = /^\$\{([^}]+)\}$/.exec(current);
    if (prop) {
      const p = new RegExp(`<${reEsc(prop[1])}>\\s*([^<\\s]+)\\s*</${reEsc(prop[1])}>`).exec(masked);
      if (!p) continue;
      current = p[1];
      const s = p.index + p[0].indexOf(p[1], prop[1].length + 2);
      place = [s, s + p[1].length];
    }
    from ??= current;
    if (compareVersions(current, version) >= 0) continue;
    if (!edits.some((e) => e[0] === place[0])) edits.push([...place, version]);
  }
  if (!edits.length) return { skip: from ? `has ${from} already${compareVersions(from, version) > 0 ? ' (newer)' : ''}` : 'sets no version of it (a parent or BOM does)' };
  for (const [s, e, text] of edits.sort((a, b) => b[0] - a[0])) out = out.slice(0, s) + text + out.slice(e);
  return { text: out, from };
}

export const CORRELATION_LOGGER = `<logger level="INFO" doc:name="Correlation ID" message="#['correlationId: ' ++ correlationId]"/>`;

/**
 * A Mule file with the correlation-ID logger as the first step of each of its flows that has a source, unless the
 * flow starts with one already. config: the project's config of the file (parsed from `text`). -> {text, added}
 */
export function withCorrelationLogger(text, config) {
  const at = [];
  for (const flow of config.flows) {
    if (flow.kind !== 'flow' || !flow.source?.node) continue;
    const first = flow.processors?.[0];
    if (first?.key === 'core:logger' && /correlationId/.test(first.node.attrs.message || '')) continue;
    const found = locateElement(text, config.source, flow.source.node);
    if (!found.error) at.push(found);
  }
  let out = text;
  for (const { start, end } of at.sort((a, b) => b.start - a.start)) {
    const lineStart = out.lastIndexOf('\n', start - 1) + 1;
    const ind = /^[ \t]*/.exec(out.slice(lineStart))[0];
    const lineEnd = out.indexOf('\n', end);
    const rest = out.slice(end, lineEnd < 0 ? out.length : lineEnd);
    // a flow written on one line stays on one line
    if (out.slice(lineStart, start).trim()) { out = `${out.slice(0, end)}${CORRELATION_LOGGER}${out.slice(end)}`; continue; }
    out = !rest.trim() && lineEnd >= 0
      ? `${out.slice(0, lineEnd + 1)}${ind}${CORRELATION_LOGGER}\n${out.slice(lineEnd + 1)}`
      : `${out.slice(0, end)}\n${ind}${CORRELATION_LOGGER}${out.slice(end)}`;
  }
  return { text: out, added: at.length };
}

/**
 * The chore's edits for one app. project: its parsed project. -> {files: {path: text}, summary} | {skip: why}
 */
export function choreEdits(chore, project) {
  if (chore.chore === 'bump') {
    const pom = project.texts.get('pom.xml');
    if (pom == null) return { skip: 'has no pom.xml' };
    const r = bumpPom(pom, chore.artifactId, chore.version);
    return r.skip ? r : { files: { 'pom.xml': r.text }, summary: `${chore.artifactId} ${r.from} → ${chore.version}` };
  }
  const files = {};
  let added = 0;
  for (const config of project.configs) {
    const r = withCorrelationLogger(project.texts.get(config.path), config);
    if (r.added) { files[config.path] = r.text; added += r.added; }
  }
  return added ? { files, summary: `${added} flow${added > 1 ? 's' : ''}` } : { skip: 'every flow with a source logs it first already' };
}
