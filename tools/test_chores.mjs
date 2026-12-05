// node tools/test_chores.mjs: chores across the owner's apps (src/core/chores.js).
import { readFile } from 'node:fs/promises';
import { loadProject } from '../src/core/project.js';
import { parseXml } from '../src/core/xml.js';
import { parseChore, describeChore, choreBranch, bumpPom, withCorrelationLogger, choreEdits, CORRELATION_LOGGER } from '../src/core/chores.js';
import { parseBranchTask } from '../src/core/branch-task.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8'));
const http = catalog.connectors.http;

eq('bump http to latest in all apps', parseChore('bump http connector to latest in all apps', catalog), { chore: 'bump', artifactId: 'mule-http-connector', label: http.name, version: http.version, latest: true, all: true });
eq('upgrade, a version, this app', parseChore('upgrade the Database connector to 1.14.1', catalog), { chore: 'bump', artifactId: 'mule-db-connector', label: catalog.connectors.db.name, version: '1.14.1', latest: false, all: false });
eq('by artifact id', parseChore('update mule-http-connector to v1.9.0 across all repos', catalog)?.version, '1.9.0');
eq('logger', parseChore('add a correlation-ID logger to every flow in all apps', catalog), { chore: 'correlation-logger', all: true });
eq('logging, this app', parseChore('Add correlation id logging to each flow', catalog), { chore: 'correlation-logger', all: false });
eq('a question is not a chore', [parseChore('should we bump http to latest in all apps?', catalog), parseChore('how do I add a correlation id logger to every flow', catalog)], [null, null]);
eq('unknown connector', parseChore('bump frobnicator to latest in all apps', catalog), null);
eq('not a branch task too', parseBranchTask('bump http connector to latest in all apps', ['main', 'qa']), null);
eq('describe, branch', [describeChore({ chore: 'bump', label: 'HTTP', version: '1.9.0', latest: false }), choreBranch({ chore: 'bump', artifactId: 'mule-http-connector', version: '1.9.0' }), choreBranch({ chore: 'correlation-logger' })],
  ['HTTP to 1.9.0 in the pom', 'chore/bump-http-1.9.0', 'chore/correlation-id-logger']);

const POM = `<project>
	<properties>
		<http.version>1.7.3</http.version>
	</properties>
	<dependencies>
		<!-- <dependency><artifactId>mule-db-connector</artifactId><version>1.0.0</version></dependency> -->
		<dependency>
			<groupId>org.mule.connectors</groupId>
			<artifactId>mule-http-connector</artifactId>
			<version>\${http.version}</version>
		</dependency>
		<dependency>
			<artifactId>mule-vm-connector</artifactId>
			<version>2.0.0</version>
		</dependency>
		<dependency>
			<artifactId>mule-sftp-connector</artifactId>
		</dependency>
	</dependencies>
</project>
`;
const b = bumpPom(POM, 'mule-http-connector', '1.9.0');
eq('through its property', [b.from, b.text.includes('<http.version>1.9.0</http.version>'), b.text.includes('<version>${http.version}</version>')], ['1.7.3', true, true]);
eq('only that line', b.text.split('\n').filter((l, i) => l !== POM.split('\n')[i]).length, 1);
eq('literal version', bumpPom(POM, 'mule-vm-connector', '2.1.0').text.includes('<artifactId>mule-vm-connector</artifactId>\n\t\t\t<version>2.1.0</version>'), true);
eq('not used (commented out)', bumpPom(POM, 'mule-db-connector', '9.0.0'), { skip: 'does not use mule-db-connector' });
eq('newer: no downgrade', bumpPom(POM, 'mule-vm-connector', '1.9.0'), { skip: 'has 2.0.0 already (newer)' });
eq('same', bumpPom(POM, 'mule-vm-connector', '2.0.0'), { skip: 'has 2.0.0 already' });
eq('no version here', bumpPom(POM, 'mule-sftp-connector', '2.0.0'), { skip: 'sets no version of it (a parent or BOM does)' });

const MULE = `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation" xmlns:http="http://www.mulesoft.org/schema/mule/http">
	<flow name="api">
		<http:listener config-ref="l" path="/x"/>
		<set-payload value="x"/>
	</flow>
	<flow name="done">
		<scheduler><scheduling-strategy><fixed-frequency frequency="1000"/></scheduling-strategy></scheduler>
		<logger message="#['correlationId: ' ++ correlationId]"/>
	</flow>
	<flow name="noSource"><logger message="x"/></flow>
	<sub-flow name="sub"><logger message="y"/></sub-flow>
	<flow name="sched"><scheduler><scheduling-strategy><fixed-frequency frequency="1000"/></scheduling-strategy></scheduler><set-payload value="y"/></flow>
</mule>
`;
const project = await loadProject({ list: async () => ['pom.xml', 'src/main/mule/api.xml'], read: async (p) => (p === 'pom.xml' ? POM : MULE) }, catalog);
const r = withCorrelationLogger(MULE, project.configFor('src/main/mule/api.xml'));
eq('two flows get it (one has it, one has no source, a sub-flow)', r.added, 2);
eq('on its own line after the listener', r.text.includes(`\t\t<http:listener config-ref="l" path="/x"/>\n\t\t${CORRELATION_LOGGER}\n\t\t<set-payload`), true);
eq('a one-line flow stays one line', r.text.includes(`</scheduler>${CORRELATION_LOGGER}<set-payload value="y"/></flow>`), true);
eq('still parses', !parseXml(r.text).error, true);
const again = await loadProject({ list: async () => ['src/main/mule/api.xml'], read: async () => r.text }, catalog);
eq('twice: nothing more', choreEdits({ chore: 'correlation-logger' }, again), { skip: 'every flow with a source logs it first already' });
eq('edits for an app: bump', choreEdits({ chore: 'bump', artifactId: 'mule-http-connector', version: '1.9.0' }, project).summary, 'mule-http-connector 1.7.3 → 1.9.0');
eq('edits for an app: logger', Object.keys(choreEdits({ chore: 'correlation-logger' }, project).files), ['src/main/mule/api.xml']);

console.log(fails ? `${fails} failed` : 'chores: all ok');
process.exit(fails ? 1 : 0);
