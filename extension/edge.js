// The edge tab: an arrow on the right edge of a code host's repository pages that slides the viewer in over the page,
// as wide as wanted (up to the whole page: the side panel cannot go that wide). Its own shadow root, so neither the
// page's styles nor its scripts reach it; the viewer runs in an extension frame, with the extension's rights, not the
// page's. The setup page turns it off (storage.sync edge).
(() => {
  if (window.top !== window || window.__mfvEdge) return;
  window.__mfvEdge = true;

  // a repository's page, not the host's own (Azure DevOps: _git; elsewhere owner/name, not settings, explore, ...)
  // the host's own top-level pages (the first part of the path only: a repository may be named "about" or "issues")
  const NOT_REPO = /^(settings|explore|dashboard|users|groups|orgs|organizations|marketplace|notifications|search|login|logout|signup|account|admin|help|-|_|new|topics|trending|collections|sponsors|features|pricing|about|codespaces|copilot|projects|issues|pulls|stars|watching|apps|enterprises|enterprise|readme|customer-stories|events|site|security|contact|team|solutions|resources|partners|education|mobile|product|blog|why-github|premium-support|github-copilot)$/i;
  const isRepoPage = (href) => {
    const u = new URL(href);
    if (/(^|\.)dev\.azure\.com$|\.visualstudio\.com$/.test(u.hostname)) return u.pathname.includes('/_git/');
    const parts = u.pathname.split('/').filter(Boolean);
    return parts.length >= 2 && !NOT_REPO.test(parts[0]);
  };
  const repoOf = (href) => {
    const u = new URL(href);
    const path = decodeURIComponent(u.pathname).toLowerCase();
    const at = /^(.*?\/_git\/[^/]+)/.exec(path) || /^(.*?)\/-\//.exec(path);
    return u.host + (at ? at[1] : path.split('/').slice(0, 3).join('/'));
  };

  const host = document.createElement('div');
  host.id = 'mule-flow-viewer-edge';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    :host { all: initial; }
    .panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 2147483646; display: flex; background: #0e0f13;
      box-shadow: -12px 0 32px rgba(0, 0, 0, .28); }
    .panel[hidden] { display: none; }
    .grip { flex: none; width: 6px; cursor: ew-resize; background: transparent; border-left: 1px solid rgba(127, 127, 127, .35); }
    .grip:hover, .dragging .grip { background: rgba(124, 108, 255, .45); }
    iframe { flex: 1; border: 0; width: 100%; height: 100%; background: #0e0f13; color-scheme: normal; }
    .dragging iframe { pointer-events: none; }
    .wait[hidden] { display: none; }
    .wait { flex: 1; display: grid; place-items: center; color: #9aa0ab; font: 13px system-ui, sans-serif; padding: 24px; text-align: center; }
    .tab { position: fixed; top: calc(50% - 26px); right: 0; z-index: 2147483647; width: 22px; height: 52px; padding: 0;
      display: grid; place-items: center; border: 1px solid rgba(127, 127, 127, .35); border-right: 0; border-radius: 9px 0 0 9px;
      background: #7c6cff; color: #fff; cursor: pointer; box-shadow: -2px 2px 10px rgba(0, 0, 0, .25); opacity: .85;
      transition: width .12s, opacity .12s; }
    .tab:hover, .tab:focus-visible { width: 28px; opacity: 1; outline: none; }
    .tab svg { width: 14px; height: 14px; transition: transform .15s; }
    .open .tab svg { transform: rotate(180deg); }
    .busy .tab svg { animation: spin 1s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
  </style>
  <div class="panel" hidden><div class="grip" title="Drag to resize. Double-click: the whole page"></div><div class="wait"></div></div>
  <button class="tab" type="button" aria-label="Mule Flow Viewer" title="Mule Flow Viewer"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg></button>`;
  const shell = document.createElement('div');
  shell.append(...root.children);
  root.append(shell);
  const panel = root.querySelector('.panel');
  const grip = root.querySelector('.grip');
  const wait = root.querySelector('.wait');
  const tab = root.querySelector('.tab');
  let frame = null;
  let asked = 0;          // the request in flight (a later click supersedes it)
  let loaded = null;      // the repository the frame shows
  let width = 0.62;       // of the window; 1 = the whole page
  let restore = 0.62;     // what double-click goes back to

  const px = () => Math.min(window.innerWidth, Math.max(360, Math.round(width * window.innerWidth)));   // a narrow window: all of it
  function place() {
    const w = px();
    panel.style.width = `${w}px`;
    tab.style.right = shell.classList.contains('open') ? `${Math.min(w, window.innerWidth - 28)}px` : '0';
  }
  window.addEventListener('resize', place);

  async function open() {
    shell.classList.add('open');
    panel.hidden = false;
    place();
    const repo = repoOf(location.href);
    if (frame && loaded === repo) return;
    if (asked && loaded === repo) return;     // already on its way
    const mine = ++asked;
    loaded = repo;
    let r;
    shell.classList.add('busy');
    wait.textContent = 'Getting the repository…';
    wait.hidden = false;
    frame?.remove();
    frame = null;
    try {
      r = await chrome.runtime.sendMessage({ type: 'edge-open', url: location.href, title: document.title,
        selection: String(getSelection() || ''), text: (document.body?.innerText || '').slice(0, 8000) });
    } catch {
      r = { error: 'The extension was updated or reloaded: reload this page.' };
    }
    if (mine !== asked) return;               // superseded by a click for another page
    asked = 0;
    shell.classList.remove('busy');
    if (!r?.url) { loaded = null; wait.textContent = r?.error || 'Could not open this page.'; return; }
    frame = document.createElement('iframe');
    frame.allow = 'clipboard-read; clipboard-write';
    frame.src = r.url;
    wait.hidden = true;
    panel.append(frame);
  }
  function close() {
    shell.classList.remove('open');
    panel.hidden = true;
    place();
  }
  tab.onclick = () => (shell.classList.contains('open') ? close() : open());

  grip.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    shell.classList.add('dragging');
    const move = (ev) => { width = Math.max(0.2, Math.min(1, (window.innerWidth - ev.clientX) / window.innerWidth)); place(); };
    const up = () => {
      shell.classList.remove('dragging');
      grip.removeEventListener('pointermove', move);
      if (width < 0.98) restore = width;
      chrome.storage.local.set({ edgeWidth: width }).catch(() => {});
    };
    grip.addEventListener('pointermove', move);
    grip.addEventListener('pointerup', up, { once: true });
    grip.addEventListener('pointercancel', up, { once: true });
  });
  grip.ondblclick = () => {
    width = width >= 0.98 ? restore : (restore = width, 1);
    place();
    chrome.storage.local.set({ edgeWidth: width }).catch(() => {});
  };

  // shown on repository pages only; the host's own navigation does not reload the page, so the address is watched
  let on = true;
  let href = '';
  let watch = 0;
  function show() {
    const repoPage = on && isRepoPage(location.href);
    if (repoPage && !host.isConnected) document.documentElement.append(host);
    if (!repoPage && host.isConnected) { close(); host.remove(); }
    // the page went to another repository while open: the viewer follows it
    else if (repoPage && shell.classList.contains('open') && loaded && repoOf(location.href) !== loaded) open();
    // the address is watched only while the edge is on
    if (on && !watch) watch = setInterval(() => { if (location.href !== href) { href = location.href; show(); } }, 1000);
    if (!on && watch) { clearInterval(watch); watch = 0; }
  }
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'sync' && c.edge) { on = c.edge.newValue !== false; show(); } });
  Promise.all([chrome.storage.sync.get({ edge: true }), chrome.storage.local.get({ edgeWidth: 0.62 })]).then(([s, l]) => {
    on = s.edge !== false;
    width = l.edgeWidth;
    if (width < 0.98) restore = width;
    href = location.href;
    show();
  });
})();
