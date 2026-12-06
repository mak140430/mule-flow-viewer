// The toolbar button (or Alt+Shift+M, or the page's context menu): hand the page to the local helper, which finds
// its clone and starts a server for it, then open the viewer on what the page shows (file, lines, branch), in a new
// tab or in Chrome's side panel next to the page (setup page: "The button opens the viewer in").
// Nothing here knows any code host: the page's URL, selection and title are all it sends.

import { openPage, DEFAULTS } from './open.js';
import { readsDirectly } from './src/adapters/remote.js';
import { HOST_FETCH, serveHostFetch } from './src/core/host-fetch.js';

// the setup guide on install, and once after an update that brings a guide not seen yet
const GUIDE_VERSION = 1;
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  chrome.contextMenus.create({ id: 'open', title: 'Open in Mule Flow Viewer', contexts: ['page', 'selection', 'link'] });
  chrome.contextMenus.create({ id: 'open-panel', title: 'Open in Mule Flow Viewer side panel', contexts: ['page', 'selection', 'link'] });
  // earlier versions let Chrome open the panel on the button
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }).catch(() => {});
  const { guideSeen = 0 } = await chrome.storage.local.get('guideSeen');
  if (reason === 'install' || (reason === 'update' && guideSeen < GUIDE_VERSION)) chrome.tabs.create({ url: 'setup.html#welcome' });
});

// The side panel has to open straight from the click, before anything is awaited (Chrome refuses it after), so the
// setting is read when the worker starts. Chrome is not left to open the panel itself: then the click event does
// not come, and without it the extension may not see the page's address.
let openIn = null;
const openInRead = chrome.storage.sync.get(DEFAULTS).then((v) => { openIn = v.openIn; });
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'sync' && changes.openIn) openIn = changes.openIn.newValue || 'tab'; });

chrome.action.onClicked.addListener((tab) => {
  globalThis.mfvClicks?.push(openIn);
  if (openIn === 'panel') return openInPanel(tab);
  // a worker that just started may not have the setting yet
  if (openIn == null) return openInRead.then(() => (openIn === 'panel' ? openInPanel(tab, true) : openFrom(tab)));
  return openFrom(tab);
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'open-panel') return openInPanel(tab, false, info.selectionText || '', info.linkUrl || '');
  return openFrom(tab, info.selectionText || '', info.linkUrl);
});

/** late: the click's moment has passed (Chrome no longer lets the panel open): the panel opens on the next click. */
function openInPanel(tab, late = false, selection = '', link = '') {
  if (!late) chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  targets.set(tab.windowId, { tabId: tab.id, selection, link });
  // a panel already open shows another page: it starts again from panel.html
  chrome.runtime.sendMessage({ type: 'panel-target', windowId: tab.windowId }).catch(() => {});
}

/** What the page shows: its URL, the selected text, its title and its first text (where a pull request names its branches). */
async function pageOf(tab, selection, link) {
  const page = { url: link || tab.url || '', title: tab.title || '', selection: selection || '', text: '' };
  try {
    const [{ result }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => ({ selection: String(getSelection() || ''), text: (document.body?.innerText || '').slice(0, 8000) }),
    });
    page.selection ||= result.selection;
    page.text = result.text;
  } catch { /* a page scripts may not run on (the Web Store, chrome://): the URL is enough */ }
  return page;
}

/** Shows on the button that something is happening: the first open of a repository you have no clone of downloads it. */
async function busy(tabId, work) {
  chrome.action.setBadgeText({ tabId, text: '…' });
  chrome.action.setTitle({ tabId, title: 'Mule Flow Viewer: getting the repository…' });
  try {
    return await work();
  } finally {
    chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
    chrome.action.setTitle({ tabId, title: '' }).catch(() => {});
  }
}

const own = (url) => url.startsWith(chrome.runtime.getURL(''));

async function openFrom(tab, selection = '', link = '') {
  // the viewer's or setup's own tab names no repository: nothing to open there
  if (own(link || tab.url || '')) return;
  const page = await pageOf(tab, selection, link);
  return busy(tab.id, () => openPage(page, { index: tab.index + 1, openerTabId: tab.id }));
}

// ------------------------------------------------------------------ the side panel

// windowId -> {tabId, selection, link}: what the context menu asked the panel of that window to open
const targets = new Map();

/** For panel.html: the viewer's (or setup's) URL for the page next to the panel, or {error}. */
async function panelPage(windowId) {
  const t = targets.get(windowId);
  targets.delete(windowId);
  const find = async () => (t ? chrome.tabs.get(t.tabId).catch(() => null) : (await chrome.tabs.query({ active: true, windowId }))[0]);
  let tab = await find();
  // right after the click Chrome may not show the address yet
  for (let i = 0; i < 5 && t && !tab?.url; i++) { await new Promise((r) => setTimeout(r, 200)); tab = await find(); }
  // no URL: Chrome did not let the extension see this page (it only may after a click on the button or the menu)
  const url = t?.link || tab?.url || '';
  const ok = url && !own(url) && /^https?:/.test(url);
  // what the panel shows, so it can follow the tabs (below)
  await chrome.storage.session.set({ [`panel:${windowId}`]: { repo: ok ? repoKey(url) : null } });
  if (!ok) return { error: url && !own(url) ? 'not-web' : 'no-page' };
  const page = await pageOf(tab, t?.selection, t?.link);
  return { url: await busy(tab.id, () => openPage(page, { urlOnly: true })) };
}

/** The repository a code host's page belongs to: Azure DevOps' _git/<name>, GitLab's path before /-/, else owner/name. */
export function repoKey(url) {
  try {
    const u = new URL(url);
    const path = decodeURIComponent(u.pathname).toLowerCase();
    const at = /^(.*?\/_git\/[^/]+)/.exec(path) || /^(.*?)\/-\//.exec(path);
    return u.host.toLowerCase() + (at ? at[1] : path.split('/').slice(0, 3).join('/'));
  } catch {
    return url;
  }
}

// The open panel follows the window's tabs: another repository in front (switched to, or navigated to) opens there.
// Chrome shows the extension the address only of the hosts it has access to (Azure DevOps, GitLab, Bitbucket);
// on other pages the panel stays as it is until the button is clicked.
const following = new Map();   // windowId -> timer: a tab switch and its loading come as several events
function follow(windowId) {
  clearTimeout(following.get(windowId));
  following.set(windowId, setTimeout(() => followTab(windowId), 350));
}
chrome.tabs.onActivated.addListener(({ windowId }) => follow(windowId));
chrome.tabs.onUpdated.addListener((tabId, change, tab) => { if (tab.active && (change.url || change.status === 'complete')) follow(tab.windowId); });

async function followTab(windowId) {
  following.delete(windowId);
  // Chrome gives side panels no window here (-1): any open one; only the window's own panel takes the message
  const panels = await chrome.runtime.getContexts?.({ contextTypes: ['SIDE_PANEL'] }).catch(() => []);
  if (!panels?.length) return;
  const [tab] = await chrome.tabs.query({ active: true, windowId });
  const url = tab?.url || '';
  if (!readsDirectly(url)) return;
  const key = `panel:${windowId}`;
  const shown = (await chrome.storage.session.get(key))[key];
  if (shown?.repo === repoKey(url)) return;
  targets.set(windowId, { tabId: tab.id, selection: '', link: '' });
  chrome.runtime.sendMessage({ type: 'panel-target', windowId }).catch(() => {});
}

// ------------------------------------------------------------------ updates

// The Web Store's updates come by themselves; Chrome waits to apply one while the extension's pages are open. Then
// they offer to restart (viewer and setup page); with none open, it applies at once.
chrome.runtime.onUpdateAvailable.addListener(async ({ version }) => {
  const open = await chrome.runtime.getContexts?.({ contextTypes: ['TAB', 'SIDE_PANEL'] }).catch(() => []);
  if (!open?.length) return chrome.runtime.reload();
  await chrome.storage.session.set({ updateReady: version });
});

// ------------------------------------------------------------------ the edge tab (edge.js)

// GitHub pages get it only once the setup page was allowed to show it there (github.com is an optional permission:
// a required one would have Chrome turn the extension off for everyone until they accepted it)
const GITHUB = { id: 'edge-github', matches: ['https://github.com/*'], js: ['edge.js'], runAt: 'document_idle' };
async function edgeOnGitHub() {
  const allowed = await chrome.permissions.contains({ origins: GITHUB.matches });
  const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [GITHUB.id] })).length > 0;
  if (allowed && !registered) await chrome.scripting.registerContentScripts([GITHUB]);
  if (!allowed && registered) await chrome.scripting.unregisterContentScripts({ ids: [GITHUB.id] });
}
chrome.permissions.onAdded.addListener(() => edgeOnGitHub().catch(() => {}));
chrome.permissions.onRemoved.addListener(() => edgeOnGitHub().catch(() => {}));
chrome.runtime.onInstalled.addListener(() => edgeOnGitHub().catch(() => {}));

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== 'edge-open' || sender.id !== chrome.runtime.id || !sender.tab || sender.frameId !== 0) return false;
  const tab = sender.tab;
  const page = { url: tab.url || msg.url || '', title: tab.title || msg.title || '', selection: String(msg.selection || ''), text: String(msg.text || '').slice(0, 8000) };
  busy(tab.id, () => openPage(page, { urlOnly: true })).then((url) => reply({ url }), (e) => reply({ error: e.message }));
  return true;
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== 'panel-page' || !own(sender.url || '')) return false;
  panelPage(msg.windowId).then(reply, (e) => reply({ error: 'failed', message: e.message }));
  return true;
});

// the viewer in the edge tab asks code hosts through here (host-fetch.js): only the extension's own pages
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type !== HOST_FETCH || sender.id !== chrome.runtime.id || !own(sender.url || '')) return false;
  serveHostFetch(msg).then(reply);
  return true;
});

// tests drive it from the service worker
globalThis.mfvOpen = (page) => openPage(page);
globalThis.mfvPanelPage = panelPage;
globalThis.mfvFollowTab = followTab;
globalThis.mfvClicks = null;   // tests: [] to record what each click knew of the setting
