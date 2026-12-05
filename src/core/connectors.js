// A connector's operation dropped on the canvas, as changes to the files: the element where it was dropped, the
// connector's namespace on the file, a global configuration when the project has none of that kind, and the
// connector in the pom when it is not there. All of it plain text edits, kept as changes for review before a push.
//
// The catalog (catalog/connectors.json) names each connector's artifact but not its Maven group: it is taken from a
// list of the well-known ones, else from the artifact's naming; a guessed group is said so.

import { locateElement } from './edits.js';

// Maven groups of connectors and modules whose group the artifact's name does not tell
const GROUPS = {
  'mule-http-connector': 'org.mule.connectors', 'mule-sockets-connector': 'org.mule.connectors',
  'mule-file-connector': 'org.mule.connectors', 'mule-ftp-connector': 'org.mule.connectors',
  'mule-sftp-connector': 'org.mule.connectors', 'mule-jms-connector': 'org.mule.connectors',
  'mule-vm-connector': 'org.mule.connectors', 'mule-email-connector': 'org.mule.connectors',
  'mule-db-connector': 'org.mule.connectors', 'mule-objectstore-connector': 'org.mule.connectors',
  'mule-wsc-connector': 'org.mule.connectors', 'mule-ldap-connector': 'org.mule.connectors',
  'mule-apikit-module': 'org.mule.modules', 'mule-apikit-soap-module': 'org.mule.modules',
  'mule-validation-module': 'org.mule.modules', 'mule-scripting-module': 'org.mule.modules',
  'mule-spring-module': 'org.mule.modules', 'mule-json-module': 'org.mule.modules',
  'mule-xml-module': 'org.mule.modules', 'mule-compression-module': 'org.mule.modules',
  'mule-oauth-module': 'org.mule.modules', 'mule-java-module': 'org.mule.module',
  'mule-secure-configuration-property-module': 'com.mulesoft.modules',
  'mule-cryptography-module': 'com.mulesoft.modules', 'mule-tracing-module': 'com.mulesoft.modules',
  'mule-oauth2-provider-module': 'com.mulesoft.modules', 'mule-custom-metrics-extension': 'com.mulesoft.modules',
  'mule-soapkit-module': 'org.mule.modules',
};

/** Test-only modules: not dropped on a flow (MUnit tests are written in src/test). */
export const TEST_ONLY = /^munit/;

// Operations whose configuration the name does not tell (null: it takes none)
const CONFIG_OF = {
  'http:request': 'request-config', 'http:polling-source': 'request-config', 'http:listener': 'listener-config',
  'http:load-static-resource': null, 'http:basic-security-filter': null,
  'sockets:send': 'request-config', 'sockets:send-and-receive': 'request-config', 'sockets:listener': 'listener-config',
  'kafka:publish': 'producer-config', 'kafka:bulk-publish': 'producer-config',
  'email:send': 'smtp',
};

/** {groupId, artifactId, version, guessed} of a catalog entry, for the pom. */
export function dependencyOf(entry) {
  const m = /^(.*)-(\d[^-]*(?:-[A-Za-z0-9.]+)?)-mule-plugin\.jar$/.exec(entry.artifact || '');
  const artifactId = m ? m[1] : (entry.artifact || '').replace(/-mule-plugin\.jar$/, '');
  const version = entry.version || m?.[2] || '';
  if (GROUPS[artifactId]) return { groupId: GROUPS[artifactId], artifactId, version, guessed: false };
  // the other modules MuleSoft publishes are org.mule.modules; connectors outside the open-source set are Select ones
  const groupId = /-module$/.test(artifactId) ? 'org.mule.modules' : 'com.mulesoft.connectors';
  return { groupId, artifactId, version, guessed: true };
}

const words = (s) => s.split(/[-_]/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

/** The configuration element an operation or source uses: the one named like it (listener → listener-config), else the first. */
export function configFor(entry, op) {
  const configs = entry.configs || [];
  if (!configs.length) return null;
  const known = CONFIG_OF[`${entry.prefix}:${op}`];
  if (known !== undefined) return known && configs.includes(known) ? known : null;
  const parts = op.split('-');
  // list-imap → imap, jce-encrypt → jce; else listener → listener-config
  return configs.find((c) => parts.includes(c.replace(/-?config$/, '')))
    || configs.find((c) => c.startsWith(parts[0])) || configs.find((c) => c === 'config') || configs[0];
}

/** The element of a configuration kind: the catalog names some without "-config" (email's smtp is <email:smtp-config>). */
export const configElement = (kind) => (/config$/.test(kind) ? kind : `${kind}-config`);

/** The schema location of a namespace: …/mule/http → …/mule/http/current/mule-http.xsd. */
export function schemaOf(ns) {
  const last = ns.replace(/\/+$/, '').split('/').pop();
  return `${ns.replace(/\/+$/, '')}/current/${last.startsWith('mule-') ? last : `mule-${last}`}.xsd`;
}

/** Where a direct child named `local` starts in an element's markup, or -1 (comments skipped). */
function ownChild(piece, local) {
  const text = piece.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)).replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, (c) => ' '.repeat(c.length));
  let depth = 0;
  for (const m of text.matchAll(/<(\/?)([\w:.-]+)[^>]*?(\/?)>/g)) {
    if (m[1]) { depth--; continue; }
    if (depth === 1 && m[2].split(':').pop() === local) return m.index;
    if (!m[3]) depth++;
  }
  return -1;
}

const indentAt = (text, at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))[0];
export const unitOf = (text) => (/\n(\t+)</.test(text) ? '\t' : (/\n( {2,})</.exec(text)?.[1].length >= 4 && !/\n {2}</.test(text) ? '    ' : '  '));

/** The <mule> start tag: {start, end, text} | null. */
function rootTag(text) {
  const m = /<mule\b[^>]*>/.exec(text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)));
  return m ? { start: m.index, end: m.index + m[0].length, text: text.slice(m.index, m.index + m[0].length) } : null;
}

/** The namespace declared on <mule> (and its schema location) when it is not. */
export function withNamespace(text, prefix, ns) {
  const root = rootTag(text);
  if (!root) return { error: 'The file has no <mule> element.' };
  let tag = root.text;
  const bound = new RegExp(`\\sxmlns:${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*=\\s*(["'])([^"']*)\\1`).exec(tag);
  if (bound && bound[2] !== ns) return { error: `The file already uses the prefix ${prefix} for ${bound[2]}.` };
  const declared = !!bound;
  const docNs = /\sxmlns:doc\s*=/.test(tag);
  if (declared && docNs) return { text };
  const ind = /\n([ \t]+)xmlns/.exec(tag)?.[1] || ' ';
  const sep = ind === ' ' ? ' ' : `\n${ind}`;
  const add = [];
  if (!declared) add.push(`xmlns:${prefix}="${ns}"`);
  if (!docNs) add.push('xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"');
  // after the last xmlns declaration, else after the tag name
  const lastNs = [...tag.matchAll(/\sxmlns(?::[\w.-]+)?\s*=\s*("[^"]*"|'[^']*')/g)].pop();
  const at = lastNs ? lastNs.index + lastNs[0].length : '<mule'.length;
  tag = tag.slice(0, at) + add.map((a) => `${sep}${a}`).join('') + tag.slice(at);
  if (!declared) {
    tag = tag.replace(/(xsi:schemaLocation\s*=\s*)(["'])([\s\S]*?)\2/, (all, k, q, v) => {
      const inner = /\n([ \t]+)\S/.exec(v)?.[1];
      return `${k}${q}${v.replace(/\s+$/, '')}${inner ? `\n${inner}` : ' '}${ns} ${schemaOf(ns)}${/\n\s*$/.test(v) ? v.match(/\n\s*$/)[0] : ''}${q}`;
    });
  }
  return { text: text.slice(0, root.start) + tag + text.slice(root.end) };
}

/**
 * Element markup for a connector's operation or source.
 * -> `<salesforce:query doc:name="Query" config-ref="Salesforce_Config"/>`
 */
export function elementOf(entry, op, configRef) {
  return `<${entry.prefix}:${op} doc:name="${esc(words(op))}"${configRef ? ` config-ref="${esc(configRef)}"` : ''}/>`;
}

/**
 * Drop `entry`'s `op` into the file `text` (parsed earlier as `src`).
 * where: {after: node} (a step: right after it), {into: node} (a flow: its last step, before its error handling),
 * or {newFlow: name} (a source: a flow of its own, at the end of the file).
 * configs: [{key ('http:request-config'), name}] the project's global configurations.
 * -> {text, config: name | null (added), configRef} | {error}
 */
export function dropConnector(text, src, where, entry, op, configs = []) {
  const kind = configFor(entry, op);
  const key = kind && `${entry.prefix}:${configElement(kind)}`;
  const existing = key && configs.find((c) => c.key === key);
  const taken = new Set(configs.map((c) => c.name));
  let configRef = existing?.name || null;
  let addConfig = null;
  if (key && !existing) {
    // Salesforce_Config for a connector with one kind; Http_Request_Config, Http_Listener_Config for one with more
    const what = (entry.configs || []).length > 1 ? words(kind.replace(/-?config$/, '')).replace(/ /g, '_') : '';
    const base = `${words(entry.prefix).replace(/ /g, '_')}${what ? `_${what}` : ''}_Config`;
    configRef = base;
    for (let n = 2; taken.has(configRef) || text.includes(`name="${configRef}"`); n++) configRef = `${base}_${n}`;
    addConfig = `<${key} name="${esc(configRef)}" doc:name="${esc(words(kind))}"/>`;
  }
  const element = elementOf(entry, op, configRef);
  const ns = withNamespace(text, entry.prefix, entry.namespace);
  if (ns.error) return ns;
  let out = ns.text;
  const shift = out.length - text.length;   // the start tag grew: what is after it moved by that much
  const unit = unitOf(out);
  const insert = (at, block, ind) => {
    // on a line of its own, indented like its neighbours
    const lineStart = out.lastIndexOf('\n', at - 1) + 1;
    const before = out.slice(lineStart, at);
    const lines = block.split('\n').map((l) => ind + l).join('\n');
    if (!before.trim()) out = `${out.slice(0, lineStart)}${lines}\n${out.slice(lineStart)}`;
    else out = `${out.slice(0, at)}\n${lines}${out.slice(at)}`;
  };
  if (where.newFlow) {
    const close = out.lastIndexOf('</mule>');
    if (close < 0) return { error: 'The file has no </mule>.' };
    insert(close, `<flow name="${esc(where.newFlow)}">\n${unit}${element}\n</flow>`, unit);
  } else {
    const node = where.after || where.into;
    const found = locateElement(text, src, node);
    if (found.error) return found;
    const start = found.start + (found.start >= rootTag(text).end ? shift : 0);
    const end = found.end + (found.start >= rootTag(text).end ? shift : 0);
    if (where.after) {
      const ind = indentAt(out, start);
      // after the element: at the start of the next line when it ends its line
      const lineEnd = out.indexOf('\n', end);
      const rest = out.slice(end, lineEnd < 0 ? out.length : lineEnd);
      if (!rest.trim() && lineEnd >= 0) out = `${out.slice(0, lineEnd + 1)}${ind}${element}\n${out.slice(lineEnd + 1)}`;
      else out = `${out.slice(0, end)}\n${ind}${element}${out.slice(end)}`;
    } else {
      const piece = out.slice(start, end);
      const ind = indentAt(out, start);
      if (/\/>\s*$/.test(piece)) {
        // <flow name="x"/>: opened up
        const opened = `${piece.replace(/\s*\/>\s*$/, '>')}\n${ind}${unit}${element}\n${ind}</${node.qname}>`;
        out = out.slice(0, start) + opened + out.slice(end);
      } else {
        // before its error handling, else before its end tag
        const eh = ownChild(piece, 'error-handler');   // the flow's own, not a <try>'s inside it
        const close = piece.lastIndexOf(`</${node.qname}`);
        insert(start + (eh >= 0 ? eh : close), element, ind + unit);
      }
    }
  }
  if (addConfig) {
    // after the last global element before the first flow, else right after <mule ...>
    const r = rootTag(out);
    const flow = /<(?:flow|sub-flow)\b/.exec(out.slice(r.end).replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)));
    const at = flow ? r.end + flow.index : r.end;
    if (flow) insert(at, addConfig, indentAt(out, at));
    else out = `${out.slice(0, r.end)}\n${unit}${addConfig}${out.slice(r.end)}`;
  }
  return { text: out, config: addConfig ? configRef : null, configRef, key };
}

/** The pom with the dependency, when it does not have it. -> {text, added} */
export function withDependency(pom, dep) {
  pom = pom.replace(/<dependencies\s*\/>/, '<dependencies></dependencies>');
  // the project's own dependencies, not those in <dependencyManagement>, a plugin's, or commented out
  const masked = pom.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length))
    .replace(/<(dependencyManagement|build|profiles)\b[\s\S]*?<\/\1>/g, (c) => ' '.repeat(c.length));
  if (new RegExp(`<artifactId>\\s*${dep.artifactId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*</artifactId>`).test(masked)) return { text: pom, added: false };
  const block = (ind, unit) => [
    `${ind}<dependency>`,
    `${ind}${unit}<groupId>${dep.groupId}</groupId>`,
    `${ind}${unit}<artifactId>${dep.artifactId}</artifactId>`,
    `${ind}${unit}<version>${dep.version}</version>`,
    `${ind}${unit}<classifier>mule-plugin</classifier>`,
    `${ind}</dependency>`,
  ].join('\n');
  const unit = unitOf(pom);
  // before the closing tag: on the lines above it when it has its line to itself, else right before it
  const before = (at, lines) => {
    const lineStart = pom.lastIndexOf('\n', at - 1) + 1;
    if (!pom.slice(lineStart, at).trim()) return `${pom.slice(0, lineStart)}${lines}\n${pom.slice(lineStart)}`;
    return `${pom.slice(0, at)}\n${lines}\n${pom.slice(at)}`;
  };
  const close = masked.indexOf('</dependencies>');
  if (close >= 0) return { text: before(close, block(indentAt(pom, close) + unit, unit)), added: true };
  const end = masked.lastIndexOf('</project>');
  if (end < 0) return { text: pom, added: false, error: 'The pom has no </project>.' };
  return { text: before(end, `${unit}<dependencies>\n${block(unit + unit, unit)}\n${unit}</dependencies>`), added: true };
}
