// The viewer in the edge tab is an extension frame inside the code host's page. When Chrome blocks third-party cookies
// it leaves out the host's SameSite=None sign-in cookies (Azure DevOps) from that frame's requests, so the browser's
// sign-in seems gone. The extension's service worker, and its pages opened on their own (tab, side panel), still send
// them: so an embedded viewer sends its requests to code hosts through the worker.

export const HOST_FETCH = 'host-fetch';

/** Whether this page is an extension page embedded in a web page (the edge tab), not opened on its own. */
export const embeddedInPage = (loc = globalThis.location) => loc?.protocol === 'chrome-extension:'
  && [...(loc.ancestorOrigins || [])].some((o) => !o.startsWith('chrome-extension:'));

const NULL_BODY = new Set([101, 103, 204, 205, 304]);

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * A fetch that sends https requests through the service worker (send: chrome.runtime.sendMessage), anything else
 * (the local helper, http) with `real`. Bodies other than text go with `real` too: the code hosts' APIs take JSON.
 */
export function proxiedFetch(real, send) {
  return async (input, init = {}) => {
    const req = typeof input === 'string' || input instanceof URL ? null : input;
    const url = new URL(req ? req.url : String(input), globalThis.location?.href);
    if (url.protocol !== 'https:' || (init.body != null && typeof init.body !== 'string') || req) return real(input, init);
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    const r = await send({ type: HOST_FETCH, url: url.href, method: init.method || 'GET', headers: [...new Headers(init.headers || {})], body: init.body ?? null, credentials: init.credentials || 'same-origin' });
    if (init.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
    if (!r || r.error) throw new TypeError(r?.error || 'Failed to fetch');
    const res = new Response(NULL_BODY.has(r.status) ? null : fromBase64(r.body), { status: r.status, statusText: r.statusText, headers: r.headers });
    Object.defineProperty(res, 'url', { value: r.url });
    Object.defineProperty(res, 'redirected', { value: r.redirected });
    return res;
  };
}

/** In the service worker: one request, only to an origin the extension may reach. -> {status, statusText, headers, url, redirected, body (base64)} | {error} */
export async function serveHostFetch(msg, { fetch = globalThis.fetch.bind(globalThis), allowed = (origin) => chrome.permissions.contains({ origins: [`${origin}/*`] }) } = {}) {
  let u;
  try { u = new URL(msg.url); } catch { return { error: 'Not a URL.' }; }
  if (u.protocol !== 'https:' || !(await allowed(u.origin))) return { error: `${u.origin} is not a code host this extension may reach.` };
  try {
    const r = await fetch(u.href, { method: msg.method || 'GET', headers: msg.headers || [], body: msg.body ?? undefined, credentials: msg.credentials || 'same-origin' });
    return { status: r.status, statusText: r.statusText, headers: [...r.headers], url: r.url, redirected: r.redirected, body: toBase64(await r.arrayBuffer()) };
  } catch (e) {
    return { error: e.message || 'Failed to fetch' };
  }
}
