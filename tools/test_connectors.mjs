// node tools/test_connectors.mjs: a connector dropped on the canvas, as edits (src/core/connectors.js).
import { readFile } from 'node:fs/promises';
import { parseXml } from '../src/core/xml.js';
import { dependencyOf, configFor, schemaOf, withNamespace, dropConnector, withDependency } from '../src/core/connectors.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, info = '') => { if (!cond) { fails++; console.log(`FAIL ${name} ${info}`); } };
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8')).connectors;

eq('dependency: open-source', dependencyOf(catalog.http), { groupId: 'org.mule.connectors', artifactId: 'mule-http-connector', version: catalog.http.version, guessed: false });
eq('dependency: Select, guessed', [dependencyOf(catalog.salesforce).groupId, dependencyOf(catalog.salesforce).guessed], ['com.mulesoft.connectors', true]);
eq('config: by name', [configFor(catalog.http, 'request'), configFor(catalog.http, 'listener'), configFor(catalog.salesforce, 'query')], ['request-config', 'listener-config', 'sfdc-config']);
eq('schema', [schemaOf('http://www.mulesoft.org/schema/mule/http'), schemaOf('http://www.mulesoft.org/schema/mule/mule-apikit')],
  ['http://www.mulesoft.org/schema/mule/http/current/mule-http.xsd', 'http://www.mulesoft.org/schema/mule/mule-apikit/current/mule-apikit.xsd']);

const FILE = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core"
	xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"
	xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
	xsi:schemaLocation="http://www.mulesoft.org/schema/mule/core http://www.mulesoft.org/schema/mule/core/current/mule.xsd">
	<!-- <logger message="quoted"/> -->
	<flow name="orders">
		<logger level="INFO" doc:name="Start" message="start"/>
		<set-payload value="x" doc:name="Set"/>
		<error-handler>
			<on-error-propagate type="ANY"><logger message="err"/></on-error-propagate>
		</error-handler>
	</flow>
	<sub-flow name="empty"/>
</mule>
`;
const doc = parseXml(FILE);
const flow = doc.root.children.find((c) => c.local === 'flow');
const logger = flow.children[0];

// after a step
let r = dropConnector(FILE, FILE, { after: logger }, catalog.salesforce, 'query', []);
ok('after: parses', !r.error && parseXml(r.text), r.error);
const after = parseXml(r.text).root;
const f2 = after.children.find((c) => c.local === 'flow');
eq('after: right after the step', f2.children.map((c) => c.qname), ['logger', 'salesforce:query', 'set-payload', 'error-handler']);
eq('after: config-ref and config', [f2.children[1].attrs['config-ref'], r.config], ['Salesforce_Config', 'Salesforce_Config']);
eq('after: config before the first flow', after.children.map((c) => c.qname).slice(0, 2), ['salesforce:sfdc-config', 'flow']);
ok('after: namespace and schema', /xmlns:salesforce="http:\/\/www.mulesoft.org\/schema\/mule\/salesforce"/.test(r.text) && r.text.includes('mule/salesforce/current/mule-salesforce.xsd"'), r.text.slice(0, 600));
ok('after: indented like its neighbours', r.text.includes('\n\t\t<salesforce:query doc:name="Query" config-ref="Salesforce_Config"/>\n'), r.text);
ok('after: the comment is untouched', r.text.includes('<!-- <logger message="quoted"/> -->'));

// into a flow: before its error handling; an existing config is used
r = dropConnector(FILE, FILE, { into: flow }, catalog.http, 'request', [{ key: 'http:request-config', name: 'Api' }]);
const f3 = parseXml(r.text).root.children.find((c) => c.local === 'flow');
eq('into: last step, before error handling', f3.children.map((c) => c.qname), ['logger', 'set-payload', 'http:request', 'error-handler']);
eq('into: the existing config', [f3.children[2].attrs['config-ref'], r.config], ['Api', null]);

// into a self-closing sub-flow
const empty = doc.root.children.find((c) => c.local === 'sub-flow');
r = dropConnector(FILE, FILE, { into: empty }, catalog.vm, 'publish', []);
const sf = parseXml(r.text).root.children.find((c) => c.local === 'sub-flow');
eq('into: opened up', sf.children.map((c) => c.qname), ['vm:publish']);

// a source: a flow of its own
r = dropConnector(FILE, FILE, { newFlow: 'http-listener-flow' }, catalog.http, 'listener', []);
const last = parseXml(r.text).root.children.filter((c) => c.local === 'flow').pop();
eq('source: new flow', [last.attrs.name, last.children[0].qname, last.children[0].attrs['config-ref']], ['http-listener-flow', 'http:listener', 'Http_Listener_Config']);

// the file changed since it was parsed (a change kept before): found by its markup
const moved = FILE.replace('<flow name="orders">', '<flow name="orders">\n\t\t<logger message="kept"/>');
r = dropConnector(moved, FILE, { after: logger }, catalog.vm, 'publish', []);
eq('moved: after the same step', parseXml(r.text).root.children.find((c) => c.local === 'flow').children.map((c) => c.qname).slice(0, 3), ['logger', 'logger', 'vm:publish']);

// namespace already there: unchanged
eq('namespace present', withNamespace(r.text, 'vm', catalog.vm.namespace).text, r.text);

// pom
const POM = `<project>
    <artifactId>orders</artifactId>
    <dependencies>
        <dependency>
            <groupId>org.mule.connectors</groupId>
            <artifactId>mule-http-connector</artifactId>
            <version>1.10.0</version>
            <classifier>mule-plugin</classifier>
        </dependency>
    </dependencies>
    <build><plugins><plugin><dependencies></dependencies></plugin></plugins></build>
</project>
`;
eq('pom: already there', withDependency(POM, dependencyOf(catalog.http)).added, false);
const p = withDependency(POM, dependencyOf(catalog.vm));
ok('pom: added in the project dependencies', p.added && p.text.indexOf('mule-vm-connector') < p.text.indexOf('<build>') && p.text.includes('\n        <dependency>\n            <groupId>org.mule.connectors</groupId>\n            <artifactId>mule-vm-connector</artifactId>'), p.text);
const bare = withDependency('<project>\n  <artifactId>x</artifactId>\n</project>\n', dependencyOf(catalog.vm));
ok('pom: no dependencies yet', bare.text.includes('  <dependencies>\n    <dependency>'), bare.text);

const oneLine = withDependency('<project><artifactId>x</artifactId></project>', dependencyOf(catalog.vm)).text;
ok('pom: on one line, inside <project>', /^<project><artifactId>x<\/artifactId>\n\s*<dependencies>[\s\S]*<\/dependencies>\n<\/project>$/.test(oneLine), oneLine);
ok('pom: on one line, parses', parseXml(oneLine).root.children.map((c) => c.local).join() === 'artifactId,dependencies');

// review fixes
eq('config: email send → smtp, list-imap → imap', [configFor(catalog.email, 'send'), configFor(catalog.email, 'list-imap')], ['smtp', 'imap']);
eq('config: kafka publish → producer', configFor(catalog.kafka, 'publish'), 'producer-config');
eq('config: http configless ops', [configFor(catalog.http, 'load-static-resource'), configFor(catalog.http, 'basic-security-filter')], [null, null]);
{
  const f = `<?xml version="1.0"?>\n<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation">\n  <flow name="f">\n    <logger message="a"/>\n  </flow>\n</mule>\n`;
  const flow = parseXml(f).root.children.find((c) => c.local === 'flow');
  const r = dropConnector(f, f, { into: flow }, catalog.email, 'send', []);
  ok('email config element is smtp-config', /<email:smtp-config name="Email_Smtp_Config"/.test(r.text), r.text);
  const t = `<?xml version="1.0"?>\n<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation">\n  <!--\n  <flow name="old"/>\n  -->\n  <flow name="f">\n    <try>\n      <logger message="a"/>\n      <error-handler><on-error-continue/></error-handler>\n    </try>\n    <logger message="b"/>\n  </flow>\n</mule>\n`;
  const tf = parseXml(t).root.children.find((c) => c.local === 'flow');
  const r2 = dropConnector(t, t, { into: tf }, catalog.db, 'select', []);
  ok('into a flow with a try: after the try, not inside it', /<logger message="b"\/>\n    <db:select/.test(r2.text), r2.text);
  ok('config not inside a comment', !/<!--[^>]*<db:config/.test(r2.text) && /-->\n[\s\S]*<db:config[\s\S]*<flow name="f">/.test(r2.text), r2.text);
  const bad = f.replace('<mule ', '<mule xmlns:db="http://example.com/other" ');
  ok('prefix bound elsewhere: refused', dropConnector(bad, bad, { into: parseXml(bad).root.children.find((c) => c.local === 'flow') }, catalog.db, 'select', []).error);
}
{
  const dep = dependencyOf(catalog.db);
  const commented = `<project>\n  <dependencies>\n    <!-- <dependency><artifactId>${dep.artifactId}</artifactId></dependency> -->\n  </dependencies>\n</project>`;
  eq('commented-out dependency is not one', withDependency(commented, dep).added, true);
  const managed = `<project>\n  <dependencyManagement><dependencies><dependency><artifactId>${dep.artifactId}</artifactId></dependency></dependencies></dependencyManagement>\n  <dependencies>\n  </dependencies>\n</project>`;
  eq('managed only: still added', withDependency(managed, dep).added, true);
  const empty = withDependency(`<project>\n  <dependencies/>\n</project>`, dep);
  ok('self-closing <dependencies/>: one block', empty.added && (empty.text.match(/<dependencies>/g) || []).length === 1, empty.text);
  eq('crypto group', dependencyOf(catalog.crypto).groupId, 'com.mulesoft.modules');
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
