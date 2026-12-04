// The side panel's first page: asks the service worker to open the page next to it, then becomes the viewer (or the
// setup page, when the helper could not serve it). The viewer starts again from here when the context menu picks
// another page (panel-target).

const MESSAGES = {
  'no-page': 'Open a Mule project on its code host (a file, a branch or a pull request), then click the button again.',
  'not-web': 'This page is not on a code host. Open a Mule project’s file, branch or pull request, then click the button again.',
};

const { id: windowId } = await chrome.windows.getCurrent();
sessionStorage.setItem('mfv.panel', String(windowId));
await import('./panel-follow.js');
const r = await chrome.runtime.sendMessage({ type: 'panel-page', windowId }).catch((e) => ({ error: 'failed', message: e.message }));
if (r?.url) location.replace(r.url);
else document.getElementById('status').textContent = MESSAGES[r?.error] || r?.message || 'Could not open this page.';
