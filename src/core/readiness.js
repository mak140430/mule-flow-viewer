// Before a push: what the changes kept here break, that the branch did not have. The project with the changes is
// checked like the branch (unresolved config-ref and flow-ref, files that do not parse, properties missing in an
// environment or defined nowhere, connectors used without their pom dependency, and the other checks that are not
// only a hint), and only what is new is shown: what was wrong before is not this change's to fix.

import { checks } from './lint.js';
import { envMatrix } from './env-matrix.js';
import { dependencyOf } from './connectors.js';

const MULE = /^src\/main\/mule\/.+\.xml$/;

/** Connectors a Mule file uses (an element in their namespace) whose artifact the pom does not have. */
function missingDependencies(project, catalog) {
  const pom = (project.texts.get('pom.xml') || '').replace(/<!--[\s\S]*?-->/g, '');
  if (!pom) return [];
  const byNs = new Map(Object.values(catalog.connectors || catalog).filter((c) => c.namespace && c.artifact).map((c) => [c.namespace, c]));
  const out = [];
  const seen = new Set();
  for (const [file, text] of project.texts) {
    if (!MULE.test(file)) continue;
    const body = text.replace(/<!--[\s\S]*?-->/g, '');
    for (const m of body.matchAll(/\bxmlns:([\w.-]+)\s*=\s*"([^"]+)"/g)) {
      const entry = byNs.get(m[2]);
      if (!entry || seen.has(entry.artifact) || !new RegExp(`<${m[1].replace(/\./g, '\\.')}:[\\w-]`).test(body)) continue;
      const dep = dependencyOf(entry);
      if (new RegExp(`<artifactId>\\s*${dep.artifactId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*</artifactId>`).test(pom)) continue;
      seen.add(entry.artifact);
      out.push({ severity: 'error', rule: 'missing-dependency', message: `Uses ${entry.name || entry.prefix} (${m[1]}:), and the pom has no ${dep.artifactId}.`, file: 'pom.xml' });
    }
  }
  return out;
}

/** What would stop the app from deploying or running as meant: [{severity, rule, message, file, line?, id?, flow?}]. */
export function deployProblems(project, catalog, { libraryFlows, libraryTexts = [] } = {}) {
  const out = checks(project, { libraryFlows, libraryTexts }).filter((c) => c.severity !== 'info');
  for (const e of project.errors || []) out.push({ severity: 'error', rule: 'parse', message: `Does not parse: ${e.message}`, file: e.path });
  for (const row of envMatrix(project, { libraryTexts }).rows) {
    const at = row.refs?.[0] || {};
    for (const p of row.problems) {
      if (p.text === 'read, but no file defines it') out.push({ severity: 'error', rule: 'undefined-property', message: `${row.key} is read, and no property file defines it.`, file: at.file, line: at.line });
      else if (p.text.startsWith('missing in ')) out.push({ severity: 'warning', rule: 'missing-property', message: `${row.key} is ${p.text}.`, file: at.file, line: at.line });
    }
  }
  out.push(...missingDependencies(project, catalog));
  return out;
}

const keyOf = (p) => `${p.rule}|${p.file || ''}|${p.message}`;

/** Problems `after` has that `before` did not (counted, as the same problem can be in a file twice); fixed: how many went. */
export function newProblems(before, after) {
  const left = new Map();
  for (const p of before) left.set(keyOf(p), (left.get(keyOf(p)) || 0) + 1);
  const added = [];
  for (const p of after) {
    const n = left.get(keyOf(p)) || 0;
    if (n) left.set(keyOf(p), n - 1);
    else added.push(p);
  }
  const fixed = [...left.values()].reduce((a, b) => a + b, 0);
  return { added: added.sort((x, y) => (x.severity === y.severity ? 0 : x.severity === 'error' ? -1 : 1)), fixed };
}
