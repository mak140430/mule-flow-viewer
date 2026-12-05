// node tools/test_service_map.mjs: the owner's apps as one system (src/core/service-map.js), on three small apps.
import { readFile } from 'node:fs/promises';
import { uniqueRepoNames } from '../src/adapters/git-host.js';
import { loadProject } from '../src/core/project.js';
import { surfaceOf, buildServiceMap, scenarioFrom, flowsReached, mermaidOf, pathPattern, pathMatch } from '../src/core/service-map.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8'));
const NS = 'xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:http="http://www.mulesoft.org/schema/mule/http" xmlns:apikit="http://www.mulesoft.org/schema/mule/mule-apikit" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation"';
const app = (files) => loadProject({ list: async () => Object.keys(files), read: async (p) => files[p] }, catalog);

// orders-papi: an API (APIkit) that calls customers-sapi by host property and pricing by an expression path
const orders = await app({
  'pom.xml': '<project><artifactId>orders-papi</artifactId></project>',
  'src/main/resources/config-dev.yaml': 'customers:\n  host: "customers-sapi-dev.cloudhub.io"\n  basePath: "/api"\npricing:\n  host: "pricing.internal"\nerp:\n  host: "erp.acme.example"\n',
  'src/main/mule/main.xml': `<mule ${NS}>
  <http:listener-config name="listener"><http:listener-connection host="0.0.0.0" port="8081"/></http:listener-config>
  <apikit:config name="orders-api-config" api="orders.raml"/>
  <http:request-config name="customers" basePath="\${customers.basePath}"><http:request-connection host="\${customers.host}" port="443" protocol="HTTPS"/></http:request-config>
  <http:request-config name="pricingConfig"><http:request-connection host="\${pricing.host}"/></http:request-config>
  <http:request-config name="erpConfig"><http:request-connection host="\${erp.host}"/></http:request-config>
  <flow name="orders-main"><http:listener config-ref="listener" path="/api/*"/><apikit:router config-ref="orders-api-config"/></flow>
  <flow name="post:\\orders:application\\json:orders-api-config"><flow-ref name="create-order"/></flow>
  <sub-flow name="create-order">
    <http:request config-ref="customers" method="GET" path="/customers/{id}" doc:name="Get customer"/>
    <http:request config-ref="pricingConfig" method="POST" path="#['/prices/' ++ vars.sku ++ '/quote']" doc:name="Quote"/>
    <http:request config-ref="erpConfig" method="POST" path="/orders" doc:name="ERP order"/>
  </sub-flow>
  <flow name="get:\\orders\\(id):orders-api-config"><logger message="x"/></flow>
</mule>`,
});
// customers-sapi: a plain listener per resource
const customers = await app({
  'src/main/mule/api.xml': `<mule ${NS}>
  <http:listener-config name="l" basePath="/api"><http:listener-connection host="0.0.0.0" port="8081"/></http:listener-config>
  <flow name="get-customer"><http:listener config-ref="l" path="/customers/{customerId}" allowedMethods="GET"/><logger message="c"/></flow>
</mule>`,
});
// pricing-sapi: nothing names it in the host, but it alone has the route
const pricing = await app({
  'src/main/mule/api.xml': `<mule ${NS}>
  <http:listener-config name="l"><http:listener-connection host="0.0.0.0" port="8081"/></http:listener-config>
  <flow name="quote"><http:listener config-ref="l" path="/prices/{sku}/quote" allowedMethods="POST"/><logger message="p"/></flow>
</mule>`,
});

eq('pattern: params', pathPattern('/customers/{id}'), '/customers/{}');
eq('pattern: expression', pathPattern("#['/prices/' ++ vars.sku ++ '/quote']"), '/prices/{}/quote');
eq('pattern: listener wildcard', pathPattern('/api/*'), '/api/*');
eq('match: parameter', pathMatch('/customers/{}', '/customers/{}'), 2);
eq('match: value into parameter', pathMatch('/customers/42', '/customers/{}'), 1);
eq('match: computed into literal', pathMatch('/prices/{}', '/prices/list'), 1);
eq('match: tail is not a parameter', pathMatch('/customers/{}', '/customers'), 0);
eq('match: tail', pathMatch('/api/orders/1', '/api/*'), 1);
eq('match: no', pathMatch('/orders', '/customers/*'), 0);

const s = [surfaceOf('orders-papi', orders, 'dev'), surfaceOf('customers-sapi', customers, 'dev'), surfaceOf('pricing-sapi', pricing, 'dev')];
eq('routes: APIkit resources, not /api/*', s[0].routes.map((r) => `${r.method} ${r.path}`).sort(), ['GET /api/orders/{id}', 'POST /api/orders']);
eq('calls: resolved', s[0].calls.map((c) => `${c.method} ${c.pattern} @${c.host}`).sort(), ['GET /api/customers/{} @customers-sapi-dev.cloudhub.io', 'POST /orders @erp.acme.example', 'POST /prices/{}/quote @pricing.internal']);
eq('calls: where', s[0].calls.map((c) => `${c.file}:${c.line > 0}`)[0], 'src/main/mule/main.xml:true');
const map = buildServiceMap(s);
eq('edges', map.edges.map((e) => `${e.from.name} -> ${e.to.name} ${e.route.path}${e.sure ? '' : ' ?'}`), ['orders-papi -> customers-sapi /api/customers/{customerId}', 'orders-papi -> pricing-sapi /prices/{sku}/quote']);
eq('outside', map.outside.map((o) => o.host), ['erp.acme.example']);
const projects = { 'orders-papi': orders, 'customers-sapi': customers, 'pricing-sapi': pricing };
const sc = scenarioFrom(map, s[0], s[0].routes.find((r) => r.method === 'POST'), (a, f) => flowsReached(projects[a.name], f));
eq('scenario: POST /orders', [sc.edges.length, sc.outside.length], [2, 1]);
const none = scenarioFrom(map, s[0], s[0].routes.find((r) => r.method === 'GET'), (a, f) => flowsReached(projects[a.name], f));
eq('scenario: GET /orders/{id} calls nothing', [none.edges.length, none.outside.length], [0, 0]);
const mm = mermaidOf(sc);
eq('mermaid', mm.split('\n')[0], 'flowchart LR');
eq('mermaid edges', mm.split('\n').filter((l) => l.includes('->')).length, 3);

// review fixes
eq('expression path: computed end kept', pathPattern("#['/prices/' ++ vars.sku]"), '/prices/{}');
eq('expression path: computed start kept', pathPattern("#[vars.base ++ '/quote']"), '/{}/quote');
{
  const m = mermaidOf({ edges: Array.from({ length: 600 }, () => ({ from: { name: 'a-app' }, to: { name: 'b-app' }, call: { method: 'GET' }, route: { method: 'GET', path: '/x' }, sure: true })), outside: [] });
  eq('600 same calls: one arrow', m.split('\n').filter((l) => l.includes('-->')).length, 1);
  eq('counted', m.includes('×600'), true);
  const c = mermaidOf({ edges: [], outside: [{ from: { name: 'ext-orders' }, host: 'orders', calls: [{ method: 'GET', path: '/' }] }] });
  eq('app ext-orders and host orders: two boxes', c.split('\n').filter((l) => /^\s+n\d+[\[(]/.test(l)).length, 2);
}

{
  const l = uniqueRepoNames([{ name: 'orders-api', id: 'A/orders-api', self: true }, { name: 'orders-api', id: 'B/orders-api' }, { name: 'x', id: 'A/x' }]);
  eq('same name in two projects: the other named by its id', l.map((r) => r.name), ['orders-api', 'B/orders-api', 'x']);
}

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exitCode = fails ? 1 : 0;
