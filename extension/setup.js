// Setup: is the helper there, and what went wrong with the last page.

import { ask, openPage, DEFAULTS } from './open.js';

// the helper of this version is published with the GitHub release v<version> (tools/build_extension.py)
const RELEASES = 'https://github.com/mak140430/mule-flow-viewer/releases/download';
const VERSION = chrome.runtime.getManifest().version;

/**
 * The one command that installs, or updates, the helper: from this version's release for an installed extension,
 * from the folder it came in for one loaded from a folder (whose version may not be released).
 */
async function installCommand() {
  const [{ os }, self] = await Promise.all([chrome.runtime.getPlatformInfo(), chrome.management.getSelf()]);
  const url = `${RELEASES}/v${VERSION}/install-helper.py`;
  const what = `Downloads helper ${VERSION} from the project's GitHub releases, checks it, and registers it for your user only (no admin rights). Run it again to update it.`;
  return {
    command: os === 'win' ? `py -c "import urllib.request as u; exec(u.urlopen('${url}').read())"` : `curl -fsSL ${url} | python3 -`,
    // loaded unpacked (a source checkout, or a version not released yet): its own helper folder works too
    what: self.installType === 'development' ? `${what} From a source checkout: ${os === 'win' ? 'py helper\\install.py' : 'python3 helper/install.py'}.` : what,
  };
}

/** A copy button on every command of `root`. */
function copyButtons(root) {
  root.querySelectorAll('pre.code').forEach((pre) => {
    if (pre.querySelector('.copy')) return;
    const copy = Object.assign(document.createElement('button'), { className: 'copy', textContent: 'Copy' });
    copy.onclick = async () => { await navigator.clipboard.writeText(pre.querySelector('code').textContent.trim()); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); };
    pre.append(copy);
  });
}

async function fillInstall(root) {
  const { command, what } = await installCommand();
  root.querySelectorAll('.install-cmd').forEach((c) => { c.textContent = command; });
  root.querySelectorAll('.install-what').forEach((c) => { c.textContent = what; });
  copyButtons(root);
}

/** A helper older than this extension (it may lack what this version asks of it). */
const older = (v) => {
  const a = String(v || '0').split('.').map(Number);
  const b = VERSION.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) < (b[i] || 0);
  return false;
};

const $ = (id) => document.getElementById(id);
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

async function helperStatus() {
  const r = await ask({ type: 'ping' });
  const old = r.ok && older(r.version);
  $('install').hidden = r.ok && !old;
  if (!$('install').hidden) await fillInstall($('install'));
  $('helper').replaceChildren();
  if (!r.ok) {
    $('helper').textContent = 'Not installed (or not reachable). Install it once:';
    return false;
  }
  const ok = document.createElement('span');
  ok.className = old ? 'feature-warn' : 'helper-ok';
  ok.textContent = old ? `Version ${r.version}, older than this extension: update it with the command below` : `Running · version ${r.version}`;
  $('helper').append(ok, ` · Python ${r.python} · git ${r.git || 'NOT FOUND (needed)'}`);
  features();
  return true;
}

// ------------------------------------------------------------------ the helper's optional features

const FEATURES = [
  { id: 'dw', name: 'DataWeave', what: 'Run scripts, MUnit test inputs and output comparisons', tool: 'the DataWeave CLI' },
  { id: 'claude', name: 'Claude Code', what: 'Ask about flows with your Claude account', tool: 'Claude Code', signIn: true },
  { id: 'codex', name: 'Codex', what: 'Ask about flows with your ChatGPT account', tool: 'Codex', signIn: true },
];
const el = (tag, props = {}, ...children) => { const e = Object.assign(document.createElement(tag), props); e.append(...children.filter((c) => c != null)); return e; };
const busy = {};   // feature -> what the helper is doing for it

/** A switch per feature (the helper remembers them), with what each needs: installed, signed in. */
async function features(again = 0) {
  const box = $('features');
  const r = await ask({ type: 'tools' });
  if (!r.ok) { box.hidden = true; return; }   // an older helper: no switches
  box.hidden = false;
  box.replaceChildren(...FEATURES.map((f) => {
    const t = r[f.id] || {};
    const on = r.features[f.id];
    const toggle = el('input', { type: 'checkbox', checked: on, onchange: async () => { await ask({ type: 'features', features: { [f.id]: toggle.checked } }); features(); } });
    let state;
    let action = null;
    if (busy[f.id]) state = el('span', { className: 'muted' }, busy[f.id]);
    else if (!t.installed) {
      state = el('span', { className: 'muted' }, 'Not installed');
      action = el('button', { textContent: 'Install', title: `Installs ${f.tool} with its maker's installer`, onclick: () => install(f) });
    } else if (f.signIn && t.signedIn === false) {
      state = el('span', { className: 'feature-warn' }, `${t.version} · not signed in`);
      action = el('button', { textContent: 'Sign in', title: 'Opens the sign-in page in your browser', onclick: () => signIn(f) });
    } else state = el('span', { className: 'helper-ok' }, `✓ ${t.version || ''}`);
    return el('label', { className: `feature${on ? '' : ' off'}` }, toggle,
      el('span', { className: 'feature-text' }, el('strong', {}, f.name), el('span', { className: 'muted' }, f.what)),
      state, on ? action : null,
      busy[`${f.id}:error`] ? el('div', { className: 'feature-error' }, busy[`${f.id}:error`]) : null);
  }));
  if (again) setTimeout(() => features(again - 1), 3000);
}

async function install(f) {
  busy[f.id] = 'Installing…';
  delete busy[`${f.id}:error`];
  features();
  const r = await ask({ type: 'install', tool: f.id });
  delete busy[f.id];
  if (!r.ok) busy[`${f.id}:error`] = r.message || 'Could not install it.';
  features();
}

async function signIn(f) {
  busy[f.id] = 'Finish signing in in the browser tab that opened…';
  features();
  await ask({ type: 'signin', tool: f.id });
  setTimeout(() => { delete busy[f.id]; features(20); }, 4000);   // ticks itself off for a minute
}

async function showProblem() {
  const key = new URLSearchParams(location.hash.slice(1)).get('s');
  const data = key && (await chrome.storage.session.get(key))[key];
  const box = $('problem');
  if (!data?.reply || data.reply.ok) return;
  const r = data.reply;
  const p = (text) => Object.assign(document.createElement('p'), { textContent: text });
  const button = (text, onclick) => Object.assign(document.createElement('button'), { textContent: text, onclick });
  // in this tab: the viewer replaces the setup page (in the side panel there is no tab: this page)
  const here = async () => { const t = await chrome.tabs.getCurrent(); return t ? { replace: t.id } : { self: true }; };
  const retry = button('Try again', async () => openPage(data, await here()));
  box.hidden = false;
  const page = Object.assign(document.createElement('p'), { className: 'muted mono setup-url', textContent: data.link || '' });
  box.replaceChildren(Object.assign(document.createElement('h2'), { textContent: 'This page could not be opened' }), page, p(r.message || r.error));
  if (r.error === 'no-helper') return;       // the install steps below say what to do
  // git can't download it: a clone of your own is the way in. Your home folder is searched unless folders are set here.
  if (r.error === 'no-remote') {
    const { roots } = await chrome.storage.sync.get(DEFAULTS);
    const folders = Object.assign(document.createElement('textarea'), { className: 'mono', rows: 2, spellcheck: false, placeholder: '~', value: roots.join('\n') });
    const label = Object.assign(document.createElement('label'), { textContent: 'Folders with your clones, one per line' });
    label.append(folders);
    box.append(label);
    retry.onclick = async () => {
      await chrome.storage.sync.set({ roots: lines(folders.value) });
      openPage(data, await here());
    };
  }
  box.append(document.createElement('br'), retry);
}

async function settings() {
  const { openIn } = await chrome.storage.sync.get(DEFAULTS);
  const mark = (v) => $('open-in').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === v));
  mark(openIn);
  $('open-in').querySelectorAll('button').forEach((b) => { b.onclick = async () => { await chrome.storage.sync.set({ openIn: b.dataset.v }); mark(b.dataset.v); }; });
  // the edge tab (edge.js): on Azure DevOps, GitLab and Bitbucket as installed; GitHub once allowed
  const github = { origins: ['https://github.com/*'] };
  const paintEdge = async () => {
    const { edge } = await chrome.storage.sync.get(DEFAULTS);
    $('edge').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.v === (edge ? 'on' : 'off')));
    $('edge-github').hidden = !edge || await chrome.permissions.contains(github);
  };
  $('edge').querySelectorAll('button').forEach((b) => { b.onclick = async () => { await chrome.storage.sync.set({ edge: b.dataset.v === 'on' }); paintEdge(); }; });
  $('edge-github-allow').onclick = async () => { await chrome.permissions.request(github).catch(() => false); paintEdge(); };
  paintEdge();
  const { tokens = {} } = await chrome.storage.local.get('tokens');
  $('tokens').hidden = !tokens['github.com'];
  $('forget-token').onclick = async () => {
    delete tokens['github.com'];
    await chrome.storage.local.set({ tokens });
    $('tokens').hidden = true;
  };
}

// ------------------------------------------------------------------ the welcome guide

async function guide() {
  const box = $('guide');
  box.hidden = false;
  await fillInstall(box);
  const { os } = await chrome.runtime.getPlatformInfo();
  const mine = os === 'mac' ? 'mac' : os === 'win' ? 'win' : 'linux';
  box.querySelectorAll('[data-os]').forEach((el) => { el.hidden = !el.dataset.os.split(' ').includes(mine); });
  copyButtons(box);
  const mark = (name, state, text) => {
    const el = box.querySelector(`.check[data-for="${name}"]`);
    el.className = `check ${state}`;
    el.textContent = text;
    el.closest('li').classList.toggle('done', state === 'ok');
  };
  // ticks itself off while open: the helper answers once it is installed
  const poll = async () => {
    if (box.hidden) return;
    const r = await ask({ type: 'ping' });
    if (r.ok) {
      mark('helper', older(r.version) ? 'bad' : 'ok', older(r.version) ? `version ${r.version}: run it again to update` : `✓ version ${r.version}`);
      mark('python', r.git ? 'ok' : 'bad', r.git ? `✓ Python ${r.python} · git ${r.git}` : `Python ${r.python} · git not found`);
      mark('dw', r.dw ? 'ok' : 'off', r.dw ? `✓ ${r.dw}` : 'not installed');
      $('guide-status').textContent = r.git ? 'Helper ready.' : 'git is still missing.';
    } else {
      mark('helper', 'bad', 'not registered yet');
      mark('python', 'off', 'checked once the helper runs');
      mark('dw', 'off', '');
      $('guide-status').textContent = '';
    }
    setTimeout(poll, 2000);
  };
  poll();
  $('guide-done').onclick = async () => {
    await chrome.storage.local.set({ guideSeen: 1 });
    box.hidden = true;
    history.replaceState(null, '', location.pathname);
    helperStatus();
    settings();
  };
}

// ------------------------------------------------------------------ updates

/** Web Store installs update by themselves within hours; this asks now. A loaded folder (unpacked) never updates. */
async function updates() {
  $('version').textContent = `version ${chrome.runtime.getManifest().version}`;
  const ready = (v) => {
    $('update-now').hidden = !v;
    $('update-now').textContent = v ? `Update to ${v} now` : '';
  };
  ready((await chrome.storage.session.get('updateReady')).updateReady);
  chrome.storage.onChanged.addListener((c, area) => { if (area === 'session' && c.updateReady) ready(c.updateReady.newValue); });
  $('update-now').onclick = () => chrome.runtime.reload();
  $('check-update').onclick = async () => {
    const link = $('check-update');
    link.textContent = 'Checking…';
    let status;
    try {
      ({ status } = await chrome.runtime.requestUpdateCheck());
    } catch {
      status = 'unpacked';
    }
    link.textContent = { update_available: 'Downloading the update…', no_update: 'Up to date', throttled: 'Checked recently: try later', unpacked: 'Loaded from a folder: install from the Chrome Web Store to get updates' }[status] || status;
    setTimeout(() => { link.textContent = 'Check for updates'; }, 6000);
  };
}

updates();
$('open-guide').onclick = guide;
$('recheck').onclick = helperStatus;
helperStatus();
showProblem();
settings();
// first install: the guide comes first
if (location.hash === '#welcome') guide();
