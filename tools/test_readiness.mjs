// node tools/test_readiness.mjs: what kept changes break before a push (src/core/readiness.js).
import { readFile } from 'node:fs/promises';
import { loadProject } from '../src/core/project.js';
import { deployProblems, newProblems } from '../src/core/readiness.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8'));
const app = (files) => loadProject({ list: async () => Object.keys(files), read: async (p) => files[p] }, catalog);

const head = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation" xmlns:http="http://www.mulesoft.org/schema/mule/http" xmlns:db="http://www.mulesoft.org/schema/mule/db">
	<configuration-properties file="config-\${env}.yaml"/>
	<http:listener-config name="listener"><http:listener-connection host="0.0.0.0" port="\${http.port}"/></http:listener-config>
	<http:request-config name="erp"><http:request-connection host="\${erp.host}"/></http:request-config>
	<flow name="orders">
		<http:listener config-ref="listener" path="/orders"/>
		<flow-ref name="ghost"/>
`;
const BASE = {
  'pom.xml': '<project><dependencies><dependency><artifactId>mule-http-connector</artifactId></dependency></dependencies></project>',
  'src/main/mule/orders.xml': `${head}\t</flow>\n</mule>\n`,
  'src/main/resources/config-dev.yaml': 'erp:\n  host: "erp.dev"\n',
  'src/main/resources/config-prod.yaml': 'erp:\n  host: "erp.prod"\n',
};
const CHANGED = {
  ...BASE,
  'src/main/mule/orders.xml': `${head}\t\t<http:request config-ref="erp2" path="/x"/>
		<flow-ref name="ghost2"/>
		<db:select config-ref="Db_Config"><db:sql>select 1</db:sql></db:select>
		<logger message="#[p('timeout')] \${new.key}"/>
	</flow>
</mule>
`,
  'src/main/resources/config-dev.yaml': 'erp:\n  host: "erp.dev"\nnew:\n  key: "x"\n',
  'src/main/mule/broken.xml': '<mule><flow name="x"></mule>',
};
const before = deployProblems(await app(BASE), catalog);
const after = deployProblems(await app(CHANGED), catalog);
const r = newProblems(before, after);
const got = r.added.map((p) => `${p.severity} ${p.rule}: ${p.message}`).sort();
eq('only what the change brings', got, [
  'error missing-config: Its configuration Db_Config is not defined in this project.',
  'error missing-config: Its configuration erp2 is not defined in this project.',
  'error missing-dependency: Uses Database (db:), and the pom has no mule-db-connector.',
  'error missing-flow: Calls ghost2, which is not in this project.',
  'error parse: Does not parse: Unexpected </mule> (line 1)',
  'error undefined-property: timeout is read, and no property file defines it.',
  'warning missing-property: new.key is missing in prod.',
].sort());
eq('ghost (already missing) is not new', r.added.some((p) => p.message.includes('ghost,')), false);
eq('errors first', r.added[0].severity, 'error');
eq('fixed counted', newProblems(after, before).fixed, r.added.length);
eq('the same problem twice: one new', newProblems([{ rule: 'a', file: 'f', message: 'm' }], [{ rule: 'a', file: 'f', message: 'm' }, { rule: 'a', file: 'f', message: 'm' }]).added.length, 1);

console.log(fails ? `${fails} failed` : 'readiness: all ok');
process.exit(fails ? 1 : 0);
