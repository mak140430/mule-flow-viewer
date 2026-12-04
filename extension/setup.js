// Setup: is the helper there, and what went wrong with the last page.

import { ask, openPage, DEFAULTS } from './open.js';

// where the helper is published (set by tools/build_extension.py --helper-url for store builds); empty: it came in the zip
const HELPER_DOWNLOAD = '';

const $ = (id) => document.getElementById(id);
const lines = (text) => text.split('\n').map((l) => l.trim()).filter(Boolean);

async function helperStatus() {
  const r = await ask({ type: 'ping' });
  $('install').hidden = r.ok;
  $('helper').replaceChildren();
  if (!r.ok) {
    $('helper').textContent = 'Not installed (or not reachable). Install it once:';
    return false;
  }
  const ok = document.createElement('span');
  ok.className = 'helper-ok';
  ok.textContent = `Running · version ${r.version}`;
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
  if (HELPER_DOWNLOAD) {
    const where = box.querySelector('[data-check="helper"] p.muted');
    where.replaceChildren('Download ', Object.assign(document.createElement('a'), { href: HELPER_DOWNLOAD, target: '_blank', rel: 'noopener', textContent: 'the helper' }),
      ', unzip it, and in that folder run:');
    box.querySelectorAll('[data-check="helper"] code').forEach((c) => { c.textContent = c.textContent.replace(/helper[\/\\]install\.py/, 'install.py'); });
  }
  const { os } = await chrome.runtime.getPlatformInfo();
  const mine = os === 'mac' ? 'mac' : os === 'win' ? 'win' : 'linux';
  box.querySelectorAll('[data-os]').forEach((el) => { el.hidden = !el.dataset.os.split(' ').includes(mine); });
  // a copy button on every command
  box.querySelectorAll('pre.code').forEach((pre) => {
    if (pre.querySelector('.copy')) return;
    const copy = Object.assign(document.createElement('button'), { className: 'copy', textContent: 'Copy' });
    copy.onclick = async () => { await navigator.clipboard.writeText(pre.innerText.replace(/Copy$/, '').trim()); copy.textContent = 'Copied'; setTimeout(() => { copy.textContent = 'Copy'; }, 1400); };
    pre.append(copy);
  });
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
      mark('helper', 'ok', `✓ version ${r.version}`);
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
