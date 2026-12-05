// node tools/test_munit_gen.mjs: a starting MUnit test written for a flow (src/core/munit-gen.js).
import { readFile } from 'node:fs/promises';
import { loadProject } from '../src/core/project.js';
import { parseXml } from '../src/core/xml.js';
import { parseTests, mockFor } from '../src/core/munit.js';
import { outboundOf, testName, testMarkup, newSuite, addToSuite, testNamesIn, withMunit, suitePath, MUNIT_VERSION } from '../src/core/munit-gen.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, info = '') => { if (!cond) { fails++; console.log(`FAIL ${name} ${info}`); } };
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8'));

const MULE = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"
	xmlns:http="http://www.mulesoft.org/schema/mule/http" xmlns:db="http://www.mulesoft.org/schema/mule/db" xmlns:vm="http://www.mulesoft.org/schema/mule/vm">
	<http:listener-config name="listener"><http:listener-connection host="0.0.0.0" port="8081"/></http:listener-config>
	<http:request-config name="erp"><http:request-connection host="erp"/></http:request-config>
	<db:config name="db"><db:my-sql-connection host="h"/></db:config>
	<vm:config name="vm"><vm:queues><vm:queue queueName="q"/></vm:queues></vm:config>
	<flow name="orders">
		<http:listener config-ref="listener" path="/orders" doc:name="Listener"/>
		<db:select config-ref="db" doc:name="Find &quot;order&quot;" doc:id="a1"><db:sql>select 1</db:sql></db:select>
		<flow-ref name="send" doc:name="Send"/>
		<flow-ref name="#[vars.dyn]" doc:name="Dynamic"/>
		<choice><when expression="#[true]"><http:request config-ref="erp" method="POST" path="/x" doc:name="Post to ERP"/></when></choice>
	</flow>
	<sub-flow name="send">
		<vm:publish config-ref="vm" queueName="q" doc:name="Publish"/>
		<http:request config-ref="erp" path="/y"/>
		<flow-ref name="orders"/>
	</sub-flow>
	<flow name="get:\\orders\\(id):orders-config"><logger message="x"/></flow>
</mule>
`;
const project = await loadProject({ list: async () => ['src/main/mule/orders.xml'], read: async () => MULE }, catalog);
const orders = project.flows.get('orders');
eq('outbound, into called flows, VM excluded, no loop', outboundOf(project, orders).map((c) => `${c.processor.node.qname}@${c.flow.name}`), ['db:select@orders', 'http:request@send', 'http:request@orders']);

eq('suite path', suitePath('src/main/mule/api/orders.xml'), 'src/test/munit/orders-test-suite.xml');
eq('test name', [testName('orders', new Set()), testName('orders', new Set(['orders-test'])), testName('get:\\orders\\(id):orders-config', new Set())], ['orders-test', 'orders-test-2', 'get-orders-id-orders-config-test']);

const t = testMarkup(project, orders, 'orders-test');
eq('three mocks', t.mocks, 3);
const suite = newSuite('src/main/mule/orders.xml', t.markup);
const doc = parseXml(suite);
ok('suite parses', !doc.error && doc.root, doc.error);
const tests = parseTests('src/test/munit/orders-test-suite.xml', doc.root);
eq('one test, runs the flow', tests.map((x) => [x.name, x.targets]), [['orders-test', ['orders']]]);
eq('mock by doc:id, then doc:name; lists return lists', tests[0].mocks.map((m) => [m.processor, m.where.map((w) => `${w.name}=${w.value}`).join(), m.payload.raw]),
  [['db:select', 'doc:id=a1', '#[[]]'], ['http:request', 'config-ref=erp,path=/y', '#[{}]'], ['http:request', 'doc:name=Post to ERP', '#[{}]']]);
ok('the mocks match the processors', outboundOf(project, orders).every((c) => mockFor(tests[0], c.processor)));
ok('quote escaped in a label', suite.includes('doc:name="Mock Find &quot;order&quot;"'), suite.match(/Mock Find[^>]*/)?.[0]);
eq('HTTP entry: a starting event', tests[0].event.payload?.raw, '#[{}]');
ok('suite config', suite.includes('<munit:config name="orders-test-suite.xml"/>'));

const api = testMarkup(project, project.flows.get('get:\\orders\\(id):orders-config'), 'get-test');
eq('API route: no mocks, uriParams', [api.mocks, /uriParams: \{ id: '1' \}/.test(api.markup), api.markup.includes('<munit:behavior>')], [0, true, false]);

// an existing suite, space-indented, without munit-tools declared
const EXISTING = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:munit="http://www.mulesoft.org/schema/mule/munit" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.mulesoft.org/schema/mule/core http://www.mulesoft.org/schema/mule/core/current/mule.xsd http://www.mulesoft.org/schema/mule/munit http://www.mulesoft.org/schema/mule/munit/current/mule-munit.xsd">
    <munit:config name="orders-test-suite.xml"/>
    <munit:test name="orders-test"><munit:execution><flow-ref name="orders"/></munit:execution></munit:test>
</mule>
`;
eq('names in a suite', [...testNamesIn(EXISTING)], ['orders-test']);
const added = addToSuite(EXISTING, testMarkup(project, orders, testName('orders', testNamesIn(EXISTING))).markup);
ok('added: tools namespace, spaces, before </mule>', added.text.includes('xmlns:munit-tools="http://www.mulesoft.org/schema/mule/munit-tools"') && added.text.includes('\n    <munit:test name="orders-test-2"') && added.text.includes('\n            <munit-tools:mock-when') && added.text.trimEnd().endsWith('</munit:test>\n</mule>'), added.text);
eq('added parses, two tests', parseTests('x', parseXml(added.text).root).map((x) => x.name), ['orders-test', 'orders-test-2']);

// the pom
const POM = `<project>
	<properties>
		<app.runtime>4.6.0</app.runtime>
	</properties>
	<dependencies>
		<dependency><groupId>org.mule.connectors</groupId><artifactId>mule-http-connector</artifactId></dependency>
	</dependencies>
	<build>
		<plugins>
			<plugin><artifactId>mule-maven-plugin</artifactId></plugin>
		</plugins>
	</build>
</project>
`;
const p = withMunit(POM);
eq('pom: what was added', p.added, [`munit.version ${MUNIT_VERSION}`, 'munit-runner', 'munit-tools', 'munit-maven-plugin']);
ok('pom: property in <properties>', p.text.includes(`\t\t<app.runtime>4.6.0</app.runtime>\n\t\t<munit.version>${MUNIT_VERSION}</munit.version>\n\t</properties>`), p.text);
ok('pom: test scope, shared version', (p.text.match(/<scope>test<\/scope>/g) || []).length === 2 && (p.text.match(/<version>\$\{munit\.version\}<\/version>/g) || []).length === 3, p.text);
ok('pom: plugin in the build', /<plugins>[\s\S]*mule-maven-plugin[\s\S]*munit-maven-plugin[\s\S]*<\/plugins>\s*<\/build>/.test(p.text), p.text);
ok('pom: still XML', !parseXml(p.text).error);
eq('pom: nothing twice', withMunit(p.text).added, []);
const bare = withMunit('<project>\n  <modelVersion>4.0.0</modelVersion>\n</project>\n');
ok('bare pom: properties, dependencies, build', bare.added.length === 4 && /<properties>[\s\S]*<dependencies>[\s\S]*<build>\n    <plugins>/.test(bare.text) && !parseXml(bare.text).error, bare.text);
ok('commented-out MUnit is missing', withMunit(POM.replace('<dependencies>', '<dependencies><!-- <artifactId>munit-runner</artifactId> -->')).added.includes('munit-runner'));

console.log(fails ? `${fails} failed` : 'munit gen: all ok');
process.exit(fails ? 1 : 0);
