// Pushing from the browser through a code host's API (no clone):
//   node tools/test_host_push.mjs <a clone of a Mule project>
// Azure DevOps end to end, through the whole remote adapter, against tools/mock_azure.py serving a throwaway copy of
// the clone; GitHub, GitLab and Bitbucket by the requests they are sent.

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { remoteAdapter } from '../src/adapters/remote.js';
import { githubHost } from '../src/adapters/github.js';
import { gitlabHost } from '../src/adapters/gitlab.js';
import { bitbucketHost } from '../src/adapters/bitbucket.js';

const source = process.argv[2];
if (!source) { console.error('usage: node tools/test_host_push.mjs <clone of a Mule project>'); process.exit(2); }
const root = fileURLToPath(new URL('..', import.meta.url));
let fails = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${!ok && detail ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`); if (!ok) fails++; };
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();

function mock(repo, extra = []) {
  const p = spawn('python3', [join(root, 'tools', 'mock_azure.py'), '--port', '0', '--org', 'acme', '--project', 'Sales', ...extra, repo], { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((ok) => p.stdout.once('data', (d) => ok({ port: JSON.parse(String(d)).port, stop: () => p.kill() })));
}

const tmp = mkdtempSync(join(tmpdir(), 'mfv-hostpush-'));
const repo = join(tmp, basename(source.replace(/\/$/, '')));
execFileSync('git', ['clone', '-q', source, repo]);
const servers = [];
try {
  // ---------------------------------------------------------------- Azure DevOps, end to end
  const m = await mock(repo);
  servers.push(m);
  const url = `https://dev.azure.com/acme/Sales/_git/${basename(repo)}`;
  const writeTokens = {};
  const a = await remoteAdapter(url, { apiOrigin: `http://127.0.0.1:${m.port}/acme`, writeTokens });
  const { tips, default: def } = await a.branches();
  const main = tips[def];
  const files = await a.list();
  const xml = files.find((f) => f.startsWith('src/main/mule/'));
  const before = await a.read(xml);

  let r = await a.push({ branch: def, from: main, files: { [xml]: 'x' }, message: 'm' });
  check('refuses the default branch', r.error === 'stable', r);
  r = await a.push({ branch: 'qa', from: main, files: { [xml]: 'x' }, message: 'm' });
  check('refuses a stable branch', r.error === 'stable', r);

  const after = before.replace('</mule>', '  <!-- changed in the browser -->\n</mule>');
  r = await a.push({ branch: 'feature/browser', from: main, files: { [xml]: after, 'src/main/resources/new.txt': 'new\n' }, message: 'From the browser' });
  check('pushes a new branch', r.ok && /^[0-9a-f]{40}$/.test(r.sha || ''), r);
  const sha = r.sha;
  check('the commit starts at main', git(repo, 'rev-parse', `${sha}^`) === main);
  check('edited file as given', git(repo, 'show', `${sha}:${xml}`) === after.trimEnd());
  check('new file added', git(repo, 'show', `${sha}:src/main/resources/new.txt`) === 'new');
  check('the adapter knows the new tip', (await a.branches()).tips['feature/browser'] === sha);

  r = await a.push({ branch: 'feature/browser', from: main, files: { [xml]: before }, message: 'stale' });
  check('refuses when the branch moved', r.error === 'moved', r);
  r = await a.push({ branch: 'feature/browser', from: sha, files: { 'src/main/resources/new.txt': null }, message: 'Remove it' });
  check('pushes onto the branch, deleting a file', r.ok && git(repo, 'rev-parse', `${r.sha}^`) === sha
    && !git(repo, 'ls-tree', '-r', '--name-only', r.sha).includes('src/main/resources/new.txt'), r);
  r = await a.push({ branch: 'feature/browser', from: r.sha, files: { 'src/main/resources/never.txt': null }, message: 'nothing' });
  check('nothing to push: says so', r.error === 'same', r);

  r = await a.push({ branch: 'merge/browser-into-main', from: main, merge: sha, files: { [xml]: after }, message: 'Merge' });
  check('merge commit with two parents', r.ok && git(repo, 'rev-list', '--parents', '-n', '1', r.sha).split(' ').length === 3, r);
  check('PR page', (await a.prUrl('feature/browser', 'main', 't')) === `https://dev.azure.com/acme/Sales/_git/${basename(repo)}/pullrequestcreate?sourceRef=feature%2Fbrowser&targetRef=main`);

  // the browser's sign-in not let to push: a token, for this session
  const m2 = await mock(repo, ['--require-token']);
  servers.push(m2);
  const tokens2 = {};
  const b = await remoteAdapter(url, { apiOrigin: `http://127.0.0.1:${m2.port}/acme`, writeTokens: tokens2 });
  r = await b.push({ branch: 'feature/token', from: main, files: { [xml]: after }, message: 'm' });
  check('asks for a token, saying why and which', r.error === 'token' && /Code: Read & write/.test(r.need) && r.site && r.tokenUrl, r);
  tokens2[r.site] = 'test-token-value';
  r = await b.push({ branch: 'feature/token', from: main, files: { [xml]: after }, message: 'm' });
  check('pushes with the token given', r.ok, r);

  // ---------------------------------------------------------------- GitHub, by its requests
  const sent = [];
  const reply = (status, body, headers = {}) => new Response(body == null ? null : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  const ghFetch = async (u, init = {}) => {
    sent.push({ u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null, auth: init.headers?.Authorization });
    if (u.endsWith('/git/commits/' + 'a'.repeat(40))) return reply(200, { tree: { sha: 't0' } });
    if (u.includes('/git/trees/') && u.includes('recursive')) return reply(200, { tree: [{ path: 'run.sh', type: 'blob', sha: 'b1', mode: '100755' }] });
    if (u.endsWith('/git/trees')) return reply(201, { sha: 't1' });
    if (u.endsWith('/git/commits')) return reply(201, { sha: 'c'.repeat(40) });
    if (u.endsWith('/git/refs')) return reply(201, {});
    if (u.includes('/git/refs/heads/')) return reply(422, { message: 'Update is not a fast forward' });
    return reply(404, {});
  };
  const ghTokens = {};
  const gh = githubHost({ owner: 'acme', repo: 'orders', rest: [], url: '' }, { fetch: ghFetch, token: '', writeTokens: ghTokens });
  const change = { branch: 'feature/x', from: 'a'.repeat(40), changes: [{ path: 'run.sh', text: 'echo\n', exists: true }, { path: 'old.txt', text: null, exists: true }], message: 'm', isNew: true };
  try { await gh.push(change); check('GitHub: asks for a token first', false); } catch (e) { check('GitHub: asks for a token first', e.code === 'token' && /Contents: Read and write/.test(e.need), e.message); }
  ghTokens['github.com'] = 'gh-test';
  const out = await gh.push(change);
  const tree = sent.find((x) => x.u.endsWith('/git/trees'));
  check('GitHub: tree on the start, mode kept, deletion', tree?.body.base_tree === 't0' && tree.body.tree[0].mode === '100755' && tree.body.tree[1].sha === null, tree?.body);
  check('GitHub: new branch made', out.sha === 'c'.repeat(40) && sent.some((x) => x.u.endsWith('/git/refs') && x.method === 'POST' && x.body.ref === 'refs/heads/feature/x'));
  check('GitHub: written with the session token', sent.filter((x) => x.method !== 'GET').every((x) => x.auth === 'Bearer gh-test'));
  try { await gh.push({ ...change, isNew: false }); check('GitHub: branch moved', false); } catch (e) { check('GitHub: branch moved', e.code === 'moved', e.message); }
  check('GitHub: PR page', gh.prUrl('feature/x', 'main', 'Do it') === 'https://github.com/acme/orders/compare/main...feature/x?expand=1&title=Do%20it');

  // ---------------------------------------------------------------- GitLab
  let glSent = null;
  const glTokens = {};
  const gl = gitlabHost({ origin: 'https://gitlab.com', path: 'acme/team/orders', rest: [], url: '' }, {
    fetch: async (u, init) => { glSent = { u, body: JSON.parse(init.body), token: init.headers['PRIVATE-TOKEN'] }; return reply(201, { id: 'd'.repeat(40) }); }, writeTokens: glTokens,
  });
  try { await gl.push(change); check('GitLab: asks for a token first', false); } catch (e) { check('GitLab: asks for a token first', e.code === 'token' && /api scope/.test(e.need), e.message); }
  glTokens['gitlab:https://gitlab.com'] = 'gl-test';
  const g = await gl.push(change);
  check('GitLab: one commit with actions', g.sha === 'd'.repeat(40) && glSent.u.endsWith('/projects/acme%2Fteam%2Forders/repository/commits')
    && glSent.body.start_sha === 'a'.repeat(40) && glSent.body.actions[0].action === 'update' && glSent.body.actions[1].action === 'delete' && glSent.token === 'gl-test', glSent);
  try { await gl.push({ ...change, merge: 'b'.repeat(40) }); check('GitLab: no merge commits, says so', false); } catch (e) { check('GitLab: no merge commits, says so', e.code === 'unsupported'); }

  // ---------------------------------------------------------------- Bitbucket
  let bbSent = null;
  const bbTokens = { 'bitbucket.org': 'me@example.invalid:bb-test' };
  const bb = bitbucketHost({ workspace: 'acme', repo: 'orders', rest: [], url: '' }, {
    fetch: async (u, init) => { bbSent = { u, form: init.body, auth: init.headers.Authorization }; return new Response(null, { status: 201, headers: { location: `https://api.bitbucket.org/2.0/repositories/acme/orders/commit/${'e'.repeat(40)}` } }); },
    writeTokens: bbTokens,
  });
  const k = await bb.push(change);
  check('Bitbucket: commit named from where it is', k.sha === 'e'.repeat(40));
  check('Bitbucket: form with parent, branch, file and deletion', bbSent.form.get('parents') === 'a'.repeat(40) && bbSent.form.get('branch') === 'feature/x'
    && bbSent.form.get('files') === 'old.txt' && (await bbSent.form.get('run.sh').text()) === 'echo\n');
  check('Bitbucket: email:token as Basic', bbSent.auth === `Basic ${btoa('me@example.invalid:bb-test')}`);
} finally {
  for (const s of servers) s.stop();
  rmSync(tmp, { recursive: true, force: true });
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
