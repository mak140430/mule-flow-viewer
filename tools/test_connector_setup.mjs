// node tools/test_connector_setup.mjs: a dropped connector's configuration filled in (src/core/connector-setup.js).
import { readFile } from 'node:fs/promises';
import { SETUPS, configMarkup, fillConfig, withProperties, keyPrefix } from '../src/core/connector-setup.js';
import { dropConnector, configElement } from '../src/core/connectors.js';
import { parseXml } from '../src/core/xml.js';
import { parseYaml, parseProperties } from '../src/core/properties.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, info = '') => { if (!cond) { fails++; console.log(`FAIL ${name} ${info}`); } };
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8')).connectors;

// every form is for a configuration the catalog's connectors have
const known = new Set(Object.values(catalog).flatMap((c) => (c.configs || []).map((k) => `${c.prefix}:${configElement(k)}`)));
for (const key of Object.keys(SETUPS)) ok(`catalog has ${key}`, known.has(key), [...known].filter((k) => k.startsWith(key.split(':')[0] + ':')).join(' '));

const FILE = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core"
	xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"
	xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
	xsi:schemaLocation="http://www.mulesoft.org/schema/mule/core http://www.mulesoft.org/schema/mule/core/current/mule.xsd">
	<flow name="orders">
		<logger level="INFO" doc:name="Start" message="start"/>
	</flow>
</mule>
`;
const src = parseXml(FILE).root;
const flow = src.children.find((c) => c.local === 'flow');
const r = dropConnector(FILE, FILE, { after: flow.children[0] }, catalog.db, 'select', []);
ok('drop adds a config', r.config && r.key === 'db:config', JSON.stringify([r.config, r.key, r.error]));

// MySQL, values to properties, the password a secure key
const mysql = SETUPS['db:config'].connections[0];
const m = configMarkup('db:config', r.config, 'Database Config', mysql, { host: 'db.local', user: 'app', password: 'NOPE', database: 'orders' }, { prefix: 'db' });
eq('mysql properties', m.properties, [['db.host', 'db.local'], ['db.port', '3306'], ['db.user', 'app'], ['db.database', 'orders']]);
eq('mysql secure', m.secure, ['db.password']);
ok('password never written', !m.markup.includes('NOPE') && m.markup.includes('password="${secure::db.password}"'), m.markup);
const filled = fillConfig(r.text, 'db:config', r.config, m.markup);
ok('filled', filled && filled.includes('\t<db:config name="Db_Config" doc:name="Database Config">') && filled.includes('\n\t\t<db:my-sql-connection host="${db.host}"') && filled.includes('\n\t</db:config>'), filled);
const doc = parseXml(filled);
ok('still parses', !doc.error && doc.root, doc.error);
const cfg = doc.root.children.find((c) => c.qname === 'db:config');
eq('connection element', cfg?.children.map((c) => c.qname), ['db:my-sql-connection']);
eq('not found', fillConfig(FILE, 'db:config', 'X', m.markup), null);

// spaces: indented like the file
const spaced = r.text.replace(/\t/g, '    ');
ok('spaces', fillConfig(spaced, 'db:config', r.config, m.markup).includes('\n        <db:my-sql-connection'));

// no property files: the values in the XML, secrets still as keys
const lit = configMarkup('db:config', 'C', 'C', mysql, { host: 'h"&<' }, { props: false, prefix: 'db' });
ok('literal escaped', lit.markup.includes('host="h&quot;&amp;&lt;"') && lit.markup.includes('${secure::db.password}') && !lit.properties.length, lit.markup);

// nested markup: JMS factory, VM queue, HTTP request base path
const jms = configMarkup('jms:config', 'J', 'J', SETUPS['jms:config'].connections[0], {}, { prefix: 'jms' });
ok('jms factory', jms.markup.includes('<jms:active-mq-connection username="${jms.username}" password="${secure::jms.password}">') && jms.markup.includes('<jms:factory-configuration brokerUrl="${jms.brokerUrl}"/>') && jms.markup.includes('</jms:active-mq-connection>'), jms.markup);
eq('jms default', jms.properties.find(([k]) => k === 'jms.brokerUrl'), ['jms.brokerUrl', 'tcp://localhost:61616']);
const vm = configMarkup('vm:config', 'V', 'V', SETUPS['vm:config'].connections[0], { queueName: 'orders' }, { prefix: 'vm' });
ok('vm queue literal', vm.markup.includes('<vm:queue queueName="orders"/>') && !vm.properties.length, vm.markup);
const req = configMarkup('http:request-config', 'R', 'R', SETUPS['http:request-config'].connections[0], { host: 'api.x' }, { prefix: 'http' });
ok('request basePath', req.markup.startsWith('<http:request-config name="R" doc:name="R" basePath="${http.basePath}">'), req.markup);

// property files: missing keys appended, existing ones kept, quoting
const y = withProperties('http:\n  port: "8081"\ndb.host: "old"', 'yaml', [['db.host', 'new'], ['db.name', 'a"b']], (k) => k === 'db.host');
eq('yaml', y, { text: 'http:\n  port: "8081"\ndb.host: "old"\ndb.name: "a\\"b"\n', added: ['db.name'] });
eq('yaml parses', parseYaml(y.text)['db.name']?.value, 'a"b');
const p = withProperties('a=1\n', 'properties', [['db.url', 'jdbc:x\\y']], () => false);
eq('properties', p.text, 'a=1\ndb.url=jdbc:x\\\\y\n');
eq('properties parses', parseProperties(p.text)['db.url']?.value, 'jdbc:x\\y');
eq('nothing to add', withProperties('a=1\n', 'properties', [['a', '2']], () => true), { text: 'a=1\n', added: [] });

eq('key prefix free', keyPrefix('http', 'HTTP_Request_config', () => false), 'http');
eq('key prefix taken', keyPrefix('http', 'HTTP_Request_config', () => true), 'http_request_config');

console.log(fails ? `${fails} failed` : 'connector setup: all ok');
process.exit(fails ? 1 : 0);
