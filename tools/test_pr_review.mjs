// node tools/test_pr_review.mjs: a pull request reviewed, its comments posted per host (src/core/pr-review.js, adapters).
import { readFile } from 'node:fs/promises';
import { loadProject } from '../src/core/project.js';
import { diffProjects } from '../src/core/diff.js';
import { changedElements, reviewRequest, parseReview, postBody } from '../src/core/pr-review.js';
import { githubHost } from '../src/adapters/github.js';
import { gitlabHost } from '../src/adapters/gitlab.js';
import { bitbucketHost } from '../src/adapters/bitbucket.js';
import { azureHost } from '../src/adapters/azure-devops.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, info = '') => { if (!cond) { fails++; console.log(`FAIL ${name} ${typeof info === 'string' ? info : JSON.stringify(info)}`); } };
const catalog = JSON.parse(await readFile(new URL('../catalog/connectors.json', import.meta.url), 'utf8'));
const app = (files) => loadProject({ list: async () => Object.keys(files), read: async (p) => files[p] }, catalog);

const xml = (steps) => `<?xml version="1.0" encoding="UTF-8"?>
<mule xmlns="http://www.mulesoft.org/schema/mule/core" xmlns:doc="http://www.mulesoft.org/schema/mule/documentation" xmlns:http="http://www.mulesoft.org/schema/mule/http">
	<flow name="orders">
		<logger message="start" doc:name="Start" doc:id="s1"/>
${steps}
	</flow>
</mule>
`;
const base = await app({ 'src/main/mule/orders.xml': xml(''), 'src/main/resources/config.yaml': 'a: "1"\n' });
const head = await app({ 'src/main/mule/orders.xml': xml('\t\t<http:request config-ref="erp" path="/x" doc:name="Call ERP" doc:id="r1"/>'), 'src/main/resources/config.yaml': 'a: "2"\n' });
const d = diffProjects(base, head);
const els = changedElements(d);
eq('changed elements: the added step', els.map((e) => [e.id, e.file, e.line, e.label, e.diff]), [[els[0]?.id, 'src/main/mule/orders.xml', 5, 'Call ERP', 'added']]);
const req = reviewRequest(d, { title: 'feature/x into main' });
ok('request lists the element with its id', req.text.includes(`- [${els[0].id}] src/main/mule/orders.xml:5 http:request "Call ERP" added in flow orders`), req.text);
eq('request: a diff per changed file', req.files.map((f) => f.path), ['src/main/mule/orders.xml.diff', 'src/main/resources/config.yaml.diff']);
ok('the diff is a diff', req.files[0].text.includes('+\t\t<http:request config-ref="erp"'));

const reply = `Here you go:\n\`\`\`json\n[{"id":"${els[0].id}","file":"x","line":1,"severity":"issue","comment":"No error handling around the ERP call."},
 {"id":"","file":"src/main/resources/config.yaml","line":1,"severity":"question","comment":"Why 2?"},
 {"id":"nope","file":"not/changed.xml","line":3,"severity":"issue","comment":"dropped"},
 {"id":"","file":"src/main/mule/orders.xml","line":5,"severity":"odd","comment":"Tied by its line."},
 {"comment":""}]\n\`\`\`\nDone [really]`;
const r = parseReview(reply, els, d);
eq('parsed: tied to the element, a file line, unknown dropped', r.comments.map((c) => [c.id, c.file, c.line, c.severity, c.label]), [
  [els[0].id, 'src/main/mule/orders.xml', 5, 'issue', 'Call ERP'],
  [null, 'src/main/resources/config.yaml', 1, 'question', 'config.yaml'],
  [els[0].id, 'src/main/mule/orders.xml', 5, 'suggestion', 'Call ERP'],
]);
eq('not a list', parseReview('No comments needed.', els, d).error, 'The answer was not a list of comments.');
eq('empty list', parseReview('[]', els, d), { comments: [] });
eq('post body', postBody({ severity: 'issue', comment: 'x' }), '**Issue:** x');

// ---------------------------------------------------------------- posting, per host
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const comment = { path: 'src/main/mule/orders.xml', line: 5, body: 'Text' };

let sent = [];
const ghTokens = {};
const gh = githubHost({ owner: 'acme', repo: 'orders', rest: ['pull', '7'], url: '' }, { writeTokens: ghTokens, fetch: async (u, init = {}) => {
  sent.push({ u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
  if (u.endsWith('/pulls/7')) return json(200, { head: { sha: 'h'.repeat(40), ref: 'feature/x', repo: { full_name: 'acme/orders' } }, base: { ref: 'main', repo: { full_name: 'acme/orders' } } });
  if (u.endsWith('/pulls/7/comments')) return sent.at(-1).body.line === 99 ? json(422, { message: 'line must be part of the diff' }) : json(201, {});
  if (u.endsWith('/issues/7/comments')) return json(201, {});
  return json(404, {});
} });
try { await gh.comment(comment); ok('GitHub: asks for a token', false); } catch (e) { ok('GitHub: asks for a token', e.code === 'token' && /Pull requests: Read and write/.test(e.need), e.message); }
ghTokens['github.com'] = 'gh-test';
eq('GitHub: inline', await gh.comment(comment), { inline: true });
const ghPost = sent.find((x) => x.u.endsWith('/pulls/7/comments'));
eq('GitHub: on the head commit, new side', [ghPost.body.commit_id, ghPost.body.path, ghPost.body.line, ghPost.body.side, ghPost.auth], ['h'.repeat(40), comment.path, 5, 'RIGHT', 'Bearer gh-test']);
eq('GitHub: a line not in the diff goes on the PR', await gh.comment({ ...comment, line: 99 }), { inline: false });
ok('GitHub: names the line', sent.at(-1).u.endsWith('/issues/7/comments') && sent.at(-1).body.body.startsWith('`src/main/mule/orders.xml:99`'), sent.at(-1));
try { await githubHost({ owner: 'a', repo: 'b', rest: [], url: '' }, { writeTokens: ghTokens }).comment(comment); ok('GitHub: no PR page', false); } catch (e) { ok('GitHub: no PR page', /Not a pull request/.test(e.message)); }

sent = [];
const gl = gitlabHost({ origin: 'https://gitlab.com', path: 'acme/orders', rest: ['merge_requests', '3'], url: '' }, { writeTokens: { 'gitlab:https://gitlab.com': 'gl-test' }, fetch: async (u, init = {}) => {
  sent.push({ u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, token: init.headers?.['PRIVATE-TOKEN'] });
  if (u.endsWith('/merge_requests/3')) return json(200, { diff_refs: { base_sha: 'b1', start_sha: 's1', head_sha: 'h1' } });
  if (u.endsWith('/discussions')) return json(201, {});
  return json(404, {});
} });
eq('GitLab: inline', await gl.comment(comment), { inline: true });
const glPost = sent.find((x) => x.u.endsWith('/merge_requests/3/discussions'));
eq('GitLab: position on the new line', [glPost.body.position.new_line, glPost.body.position.new_path, glPost.body.position.head_sha, glPost.token], [5, comment.path, 'h1', 'gl-test']);

sent = [];
const bb = bitbucketHost({ workspace: 'acme', repo: 'orders', rest: ['pull-requests', '4'], url: '' }, { writeTokens: { 'bitbucket.org': 'me@example.invalid:bb' }, fetch: async (u, init = {}) => {
  sent.push({ u, body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
  return json(201, {});
} });
eq('Bitbucket: inline', await bb.comment(comment), { inline: true });
eq('Bitbucket: request', [sent[0].u.endsWith('/repositories/acme/orders/pullrequests/4/comments'), sent[0].body], [true, { content: { raw: 'Text' }, inline: { path: comment.path, to: 5 } }]);

sent = [];
const az = azureHost({ origin: 'https://dev.azure.com/acme', project: 'proj', repo: 'orders', url: 'https://dev.azure.com/acme/proj/_git/orders/pullrequest/12' }, { fetch: async (u, init = {}) => {
  sent.push({ u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, cred: init.credentials });
  return json(200, { id: 1 });
} });
eq('Azure DevOps: inline', await az.comment(comment), { inline: true });
const azPost = sent.find((x) => x.method === 'POST');
ok('Azure DevOps: a thread on the right side of the file, with the sign-in', /\/pullRequests\/12\/threads\?api-version=/.test(azPost.u) && azPost.body.threadContext.filePath === '/src/main/mule/orders.xml'
  && azPost.body.threadContext.rightFileStart.line === 5 && azPost.body.comments[0].content === 'Text' && azPost.cred === 'include', azPost);

console.log(fails ? `${fails} failed` : 'pr review: all ok');
process.exit(fails ? 1 : 0);
