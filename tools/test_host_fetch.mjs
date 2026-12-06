// host-fetch.js: the edge tab's requests to code hosts, sent through the service worker.
import assert from 'node:assert/strict';
import { proxiedFetch, serveHostFetch, embeddedInPage } from '../src/core/host-fetch.js';

let failed = 0;
const test = async (name, fn) => { try { await fn(); } catch (e) { failed++; console.log(`FAIL ${name}: ${e.message}`); } };

// the worker side, with a stand-in fetch
const seen = [];
const fakeFetch = async (url, init) => {
  seen.push({ url, init });
  if (url.endsWith('/empty')) return new Response(null, { status: 204 });
  if (url.endsWith('/bytes')) return new Response(new Uint8Array([0, 255, 1, 128]), { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
  if (url.endsWith('/down')) throw new TypeError('network down');
  return new Response(JSON.stringify({ ok: 1 }), { status: 203, statusText: 'Non-Authoritative', headers: { 'Content-Type': 'application/json', 'x-ms-continuationtoken': 'abc' } });
};
const allowed = async (origin) => origin === 'https://dev.azure.com';
const worker = (msg) => serveHostFetch(msg, { fetch: fakeFetch, allowed });
const real = async () => 'direct';
const f = proxiedFetch(real, worker);

await test('JSON round trip: status, headers, body, credentials and method passed on', async () => {
  const r = await f('https://dev.azure.com/o/p/_apis/x?api-version=7.1', { method: 'POST', credentials: 'include', headers: { Accept: 'application/json' }, body: '{"a":1}' });
  assert.equal(r.status, 203);
  assert.equal(r.statusText, 'Non-Authoritative');
  assert.equal(r.headers.get('x-ms-continuationtoken'), 'abc');
  assert.deepEqual(await r.json(), { ok: 1 });
  const s = seen.at(-1);
  assert.equal(s.init.method, 'POST');
  assert.equal(s.init.credentials, 'include');
  assert.equal(s.init.body, '{"a":1}');
  assert.deepEqual(s.init.headers, [['accept', 'application/json']]);
});
await test('bytes kept exact', async () => {
  const r = await f('https://dev.azure.com/bytes');
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [0, 255, 1, 128]);
});
await test('a 204 has no body', async () => { const r = await f('https://dev.azure.com/empty'); assert.equal(r.status, 204); assert.equal(await r.text(), ''); });
await test('a network failure is a TypeError, like fetch', async () => { await assert.rejects(f('https://dev.azure.com/down'), TypeError); });
await test('another origin is refused by the worker', async () => {
  const before = seen.length;
  await assert.rejects(f('https://evil.example/steal'), /not a code host/);
  assert.equal(seen.length, before);
});
await test('http (the local helper) and non-text bodies go direct', async () => {
  assert.equal(await f('http://127.0.0.1:8123/api/ai'), 'direct');
  assert.equal(await f('https://dev.azure.com/x', { method: 'POST', body: new Uint8Array([1]) }), 'direct');
});
await test('an aborted signal is an AbortError', async () => {
  const c = new AbortController(); c.abort();
  await assert.rejects(f('https://dev.azure.com/x', { signal: c.signal }), { name: 'AbortError' });
});
await test('embedded only inside a web page', async () => {
  assert.equal(embeddedInPage({ protocol: 'chrome-extension:', ancestorOrigins: ['https://dev.azure.com'] }), true);
  assert.equal(embeddedInPage({ protocol: 'chrome-extension:', ancestorOrigins: ['chrome-extension://abc'] }), false);
  assert.equal(embeddedInPage({ protocol: 'chrome-extension:', ancestorOrigins: [] }), false);
  assert.equal(embeddedInPage({ protocol: 'http:', ancestorOrigins: ['https://x'] }), false);
});

console.log(failed ? `${failed} failed` : 'host fetch: all ok');
process.exit(failed ? 1 : 0);
