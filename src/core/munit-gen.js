// A starting MUnit test for a flow: every call it makes to another system mocked (in the flows it calls too), the
// flow run with a starting event, its result checked not to be null. Written to the flow file's test suite (made
// when there is none), with MUnit added to the pom when it is missing: plain edits, kept as changes like any other.
// The mocks return empty values: a start to fill in, not a test of the flow's logic.

import { walkFlow } from './model.js';
import { NOT_OUTBOUND, apikitRoute } from './surface.js';
import { withNamespace, unitOf } from './connectors.js';

export const MUNIT_VERSION = '3.7.5';
const MUNIT_NS = 'http://www.mulesoft.org/schema/mule/munit';
const TOOLS_NS = 'http://www.mulesoft.org/schema/mule/munit-tools';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// operations that return a list
const LIST = /^(db:(select|stored-procedure)|salesforce:(query|query-all|query-single)|.*:(list|search|query)[\w-]*)$/;

/** The suite a Mule file's tests go in: src/test/munit/<file name>-test-suite.xml. */
export const suitePath = (muleFile) => `src/test/munit/${muleFile.split('/').pop().replace(/\.xml$/, '')}-test-suite.xml`;

/**
 * The processors a flow reaches other systems through, in the order they run, into the flows it calls by name.
 * -> [{processor, flow}]
 */
export function outboundOf(project, flow) {
  const out = [];
  const seen = new Set();
  const visit = (f) => {
    if (seen.has(f.name)) return;
    seen.add(f.name);
    walkFlow(f, (p) => {
      if (p.kind === 'source') return;
      if (p.kind === 'flow-ref' && !p.dynamic && project.flows.has(p.target)) return visit(project.flows.get(p.target));
      const ref = p.node?.attrs['config-ref'];
      const g = ref && project.globals.get(ref);
      if (g && !NOT_OUTBOUND.test(g.key)) out.push({ processor: p, flow: f });
    });
  };
  visit(flow);
  return out;
}

/** A test name from a flow name, not one of `taken`. */
export function testName(flowName, taken) {
  const base = `${flowName.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'flow'}-test`;
  let name = base;
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
  return name;
}

// what tells a processor apart from others of its kind: its id, else its name, else what it is set to call
const IDENTIFY = [['doc:id'], ['doc:name'], ['config-ref', 'path', 'queueName', 'destination', 'url', 'key']];

function mock(p) {
  const a = p.node.attrs;
  const attrs = IDENTIFY.map((names) => names.filter((n) => a[n] && !a[n].includes('#['))).find((names) => names.length) || [];
  const where = attrs.length ? `\n\t\t\t\t<munit-tools:with-attributes>\n${attrs.map((n) => `\t\t\t\t\t<munit-tools:with-attribute whereValue="${esc(a[n])}" attributeName="${n}"/>`).join('\n')}\n\t\t\t\t</munit-tools:with-attributes>` : '';
  const payload = LIST.test(p.node.qname) ? '#[[]]' : '#[{}]';
  return `\t\t\t<munit-tools:mock-when doc:name="Mock ${esc(p.label)}" processor="${esc(p.node.qname)}">${where}
\t\t\t\t<munit-tools:then-return>
\t\t\t\t\t<munit-tools:payload value="${payload}" mediaType="application/json"/>
\t\t\t\t</munit-tools:then-return>
\t\t\t</munit-tools:mock-when>`;
}

/** The starting event: for an HTTP or API entry, a JSON body and the attributes its route takes. */
function startEvent(flow) {
  const route = apikitRoute(flow.name);
  const http = route || flow.source?.key === 'http:listener';
  if (!http) return '';
  const params = route ? [...route.path.matchAll(/\{([^}]+)\}/g)].map((m) => `${/^[A-Za-z_]\w*$/.test(m[1]) ? m[1] : `'${m[1]}'`}: '1'`) : [];
  const attributes = `#[{ headers: {}, queryParams: {}, uriParams: {${params.length ? ` ${params.join(', ')} ` : ''}} }]`;
  return `\t\t\t<munit:set-event doc:name="Set event">
\t\t\t\t<munit:payload value="#[{}]" mediaType="application/json"/>
\t\t\t\t<munit:attributes value="${esc(attributes)}"/>
\t\t\t</munit:set-event>\n`;
}

/** The <munit:test> for a flow, tab-indented one level in. -> {markup, mocks: number} */
export function testMarkup(project, flow, name) {
  const calls = outboundOf(project, flow);
  const behavior = calls.length ? `\t\t<munit:behavior>\n${calls.map((c) => mock(c.processor)).join('\n')}\n\t\t</munit:behavior>\n` : '';
  const markup = `\t<munit:test name="${esc(name)}" description="${esc(`${flow.name}: runs with its calls to other systems mocked`)}">
${behavior}\t\t<munit:execution>
${startEvent(flow)}\t\t\t<flow-ref doc:name="${esc(`Run ${flow.name}`)}" name="${esc(flow.name)}"/>
\t\t</munit:execution>
\t\t<munit:validation>
\t\t\t<munit-tools:assert-that doc:name="Result" expression="#[payload]" is="#[MunitTools::notNullValue()]"/>
\t\t</munit:validation>
\t</munit:test>`;
  return { markup, mocks: calls.length };
}

/** A new suite for a Mule file, holding `test` (tab-indented markup). */
export function newSuite(muleFile, test) {
  const name = suitePath(muleFile).split('/').pop();
  return `<?xml version="1.0" encoding="UTF-8"?>

<mule xmlns="http://www.mulesoft.org/schema/mule/core"
\txmlns:doc="http://www.mulesoft.org/schema/mule/documentation"
\txmlns:munit="${MUNIT_NS}"
\txmlns:munit-tools="${TOOLS_NS}"
\txmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
\txsi:schemaLocation="http://www.mulesoft.org/schema/mule/core http://www.mulesoft.org/schema/mule/core/current/mule.xsd
\t\t${MUNIT_NS} ${MUNIT_NS}/current/mule-munit.xsd
\t\t${TOOLS_NS} ${TOOLS_NS}/current/mule-munit-tools.xsd">
\t<munit:config name="${esc(name)}"/>
${test}
</mule>
`;
}

/** An existing suite with `test` added before </mule>, its namespaces declared, indented like the file. -> {text} | {error} */
export function addToSuite(text, test) {
  let out = text;
  for (const [prefix, ns] of [['munit', MUNIT_NS], ['munit-tools', TOOLS_NS]]) {
    const r = withNamespace(out, prefix, ns);
    if (r.error) return r;
    out = r.text;
  }
  const close = out.lastIndexOf('</mule>');
  if (close < 0) return { error: 'The suite has no </mule>.' };
  const unit = unitOf(out);
  const block = test.split('\n').map((l) => l.replace(/^\t+/, (t) => unit.repeat(t.length))).join('\n');
  const lineStart = out.lastIndexOf('\n', close - 1) + 1;
  const own = !out.slice(lineStart, close).trim();
  return { text: own ? `${out.slice(0, lineStart)}${block}\n${out.slice(lineStart)}` : `${out.slice(0, close)}\n${block}\n${out.slice(close)}` };
}

/** The names of the <munit:test> elements in a suite's text. */
export const testNamesIn = (text) => new Set([...(text || '').matchAll(/<munit:test\b[^>]*?\bname="([^"]*)"/g)].map((m) => m[1]));

/**
 * The pom with what MUnit needs to run, when missing: munit-runner and munit-tools (test scope), the
 * munit-maven-plugin, and a munit.version property they share. -> {text, added: [what]}
 */
export function withMunit(pom) {
  const masked = pom.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  const has = (artifact) => new RegExp(`<artifactId>\\s*${reEsc(artifact)}\\s*</artifactId>`).test(masked);
  const unit = unitOf(pom);
  const added = [];
  let out = pom;
  const at = (text, tag, from = 0) => {
    const m = text.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)).slice(from).search(tag);
    return m < 0 ? -1 : from + m;
  };
  const indentOf = (text, i) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', i - 1) + 1))[0];
  // lines put on their own line(s) above a closing tag
  const before = (text, i, lines) => {
    const lineStart = text.lastIndexOf('\n', i - 1) + 1;
    return text.slice(lineStart, i).trim() ? `${text.slice(0, i)}\n${lines}\n${text.slice(i)}` : `${text.slice(0, lineStart)}${lines}\n${text.slice(lineStart)}`;
  };
  const block = (ind, lines) => lines.map(([d, l]) => ind + unit.repeat(d) + l).join('\n');
  const v = '${munit.version}';
  if (!/<munit\.version>/.test(masked)) {
    const props = at(out, /<\/properties>/);
    const project = at(out, /<\/project>/);
    if (props >= 0 && at(out, /<properties>/) < props) out = before(out, props, `${indentOf(out, props)}${unit}<munit.version>${MUNIT_VERSION}</munit.version>`);
    else if (project >= 0) out = before(out, project, block(unit, [[0, '<properties>'], [1, `<munit.version>${MUNIT_VERSION}</munit.version>`], [0, '</properties>']]));
    added.push(`munit.version ${MUNIT_VERSION}`);
  }
  const deps = ['munit-runner', 'munit-tools'].filter((a) => !has(a));
  if (deps.length) {
    const lines = (ind) => deps.map((a) => block(ind, [[0, '<dependency>'], [1, '<groupId>com.mulesoft.munit</groupId>'], [1, `<artifactId>${a}</artifactId>`], [1, `<version>${v}</version>`], [1, '<classifier>mule-plugin</classifier>'], [1, '<scope>test</scope>'], [0, '</dependency>']])).join('\n');
    // the project's own <dependencies>, not <dependencyManagement>'s
    const m2 = out.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)).replace(/<(dependencyManagement|build|profiles)\b[\s\S]*?<\/\1>/g, (c) => ' '.repeat(c.length));
    const close = m2.indexOf('</dependencies>');
    if (close >= 0) out = before(out, close, lines(indentOf(out, close) + unit));
    else {
      const end = at(out, /<\/project>/);
      if (end < 0) return { text: pom, added: [], error: 'The pom has no </project>.' };
      out = before(out, end, `${unit}<dependencies>\n${lines(unit + unit)}\n${unit}</dependencies>`);
    }
    added.push(...deps);
  }
  if (!has('munit-maven-plugin')) {
    const plugin = (ind) => block(ind, [[0, '<plugin>'], [1, '<groupId>com.mulesoft.munit.tools</groupId>'], [1, '<artifactId>munit-maven-plugin</artifactId>'], [1, `<version>${v}</version>`],
      [1, '<executions>'], [2, '<execution>'], [3, '<id>test</id>'], [3, '<phase>test</phase>'], [3, '<goals>'], [4, '<goal>test</goal>'], [4, '<goal>coverage-report</goal>'], [3, '</goals>'], [2, '</execution>'], [1, '</executions>'],
      [1, '<configuration>'], [2, '<coverage>'], [3, '<runCoverage>true</runCoverage>'], [3, '<formats>'], [4, '<format>html</format>'], [3, '</formats>'], [2, '</coverage>'], [1, '</configuration>'], [0, '</plugin>']]);
    // the build's own <plugins>, not <pluginManagement>'s
    const m3 = out.replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length)).replace(/<(pluginManagement|profiles)\b[\s\S]*?<\/\1>/g, (c) => ' '.repeat(c.length));
    const build = m3.indexOf('<build>');
    const plugins = build >= 0 ? m3.indexOf('</plugins>', build) : -1;
    const buildEnd = build >= 0 ? m3.indexOf('</build>', build) : -1;
    if (plugins >= 0 && plugins < buildEnd) out = before(out, plugins, plugin(indentOf(out, plugins) + unit));
    else if (buildEnd >= 0) out = before(out, buildEnd, `${indentOf(out, buildEnd)}${unit}<plugins>\n${plugin(indentOf(out, buildEnd) + unit + unit)}\n${indentOf(out, buildEnd)}${unit}</plugins>`);
    else {
      const end = at(out, /<\/project>/);
      out = before(out, end, `${unit}<build>\n${unit}${unit}<plugins>\n${plugin(unit.repeat(3))}\n${unit}${unit}</plugins>\n${unit}</build>`);
    }
    added.push('munit-maven-plugin');
  }
  return { text: out, added };
}
