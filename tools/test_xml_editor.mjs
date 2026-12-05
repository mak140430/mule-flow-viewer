// node tools/test_xml_editor.mjs: what the XML editor suggests as you type (src/core/xml-editor.js).
import { readFile } from 'node:fs/promises';
import { suggestFor, elementNames } from '../src/core/xml-editor.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8')).connectors;
const data = {
  elements: ['flow', 'flow-ref', 'logger', 'http:request', 'http:listener'],
  attributes: (q) => (q === 'http:request' ? ['method', 'path', 'config-ref'] : []),
  configs: ['Customers_API', 'Orders_DB'],
  flows: ['create-order', 'get-customer'],
  properties: ['customers.host', 'customers.port', 'db.url'],
};
const labels = (r) => r?.items.map((i) => i.label);

eq('element name', labels(suggestFor('<flow name="x">\n  <log', data)), ['logger']);
eq('element: prefix first', labels(suggestFor('  <http:', data)), ['http:request', 'http:listener']);
eq('element: from', suggestFor('  <http:re', data).from, 3);
eq('attribute: the element\'s own first', labels(suggestFor('<http:request me', data))[0], 'method');
eq('attribute: nothing typed, its own first', labels(suggestFor('<http:request ', data, { force: true })).slice(0, 3), ['method', 'path', 'config-ref']);
eq('attribute: caret inside quotes', suggestFor('<http:request me', data).items[0].insert, 'method="|"');
eq('attribute: not one already there', labels(suggestFor('<http:request method="GET" config-ref="x" pa', data)), ['path']);
eq('config-ref values', labels(suggestFor('<http:request config-ref="Cus', data)), ['Customers_API']);
eq('config-ref: all on empty', labels(suggestFor('<http:request config-ref="', data)), ['Customers_API', 'Orders_DB']);
eq('flow-ref names', labels(suggestFor('<flow-ref name="get', data)), ['get-customer']);
eq('property keys', labels(suggestFor('<http:request path="${customers.', data)), ['customers.host', 'customers.port']);
eq('property: closes the brace', suggestFor('host="${db', data).items[0].insert, 'db.url}');
eq('nothing between tags', suggestFor('<logger message="x"/>\n  ', data), null);
eq('nothing in other values', suggestFor('<logger message="hel', data), null);
eq('nothing in a closing tag', suggestFor('</fl', data), null);
eq('nothing for the exact word', suggestFor('<logger', data), null);

const file = '<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:vm="http://www.mulesoft.org/schema/mule/vm" xmlns:q="http://www.mulesoft.org/schema/mule/http">';
const names = elementNames(file, catalog, ['custom:thing']);
eq('catalog names for declared namespaces', ['vm:publish', 'vm:listener', 'vm:config', 'q:request', 'q:listener-config', 'logger', 'custom:thing'].map((n) => names.includes(n)), Array(7).fill(true));
eq('not for namespaces not declared', names.some((n) => n.startsWith('salesforce:')), false);

// review fixes
eq('after a bare space: no list unless asked', suggestFor('<http:request ', data), null);
eq('inside CDATA: none', suggestFor('<ee:set-payload><![CDATA[%dw 2.0\n---\nif (payload.count < l', data), null);
eq('inside a comment: none', suggestFor('<!-- <log', data), null);
eq('> inside a value: still in the tag', labels(suggestFor('<set-variable value="#[a > 1]" var', data) || []).includes('variableName'), true);
eq('property before an existing brace: no second one', suggestFor('${db.u', data, { after: '}' })?.items[0]?.insert.endsWith('}'), false);

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
