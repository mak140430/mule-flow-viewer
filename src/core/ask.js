// The Ask window: questions about the open project, answered by Claude Code or Codex (or both side by side) on this
// computer, through the local helper's server (tools/ai_runner.py). Nothing is cloned: the files that matter go with
// each question as the viewer already has them, at the version shown. A floating window: drag its title bar, pull
// any edge, maximize it to read, minimize it to a bar; in the side panel it is a sheet over the canvas.

import { h } from './dom.js';
import { renderMarkdown } from './markdown.js';
import { renderDiagram } from './diagram.js';
import { parseEdit, applyEdit, unifiedDiff, countChanges } from './edits.js';
import { pickFile, pickRepo } from './branch-picker.js';

export const INSTALL = {
  claude: {
    name: 'Claude Code',
    steps: [['macOS, Linux', 'curl -fsSL https://claude.ai/install.sh | bash'], ['Windows (PowerShell)', 'irm https://claude.ai/install.ps1 | iex']],
    signIn: 'claude',
    docs: 'https://code.claude.com/docs/en/setup',
  },
  codex: {
    name: 'Codex',
    steps: [['Node.js', 'npm install -g @openai/codex'], ['macOS', 'brew install --cask codex']],
    signIn: 'codex',
    docs: 'https://github.com/openai/codex',
    note: 'The ChatGPT desktop app and the Codex extension for VS Code already include it.',
  },
};

const AUTO_BUDGET = 200_000;   // characters of files picked automatically (about 50k tokens)
const FILE_MAX = 300_000;      // one attached file
const MIN_W = 320;
const MIN_H = 260;
const LOCAL = '\u0000local';

/** A short fingerprint of a text (FNV-1a), to tell whether files changed. */
function hashOf(text) {
  let x = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) x = Math.imul(x ^ text.charCodeAt(i), 0x01000193);
  return (x >>> 0).toString(36);
}

const randomId = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => 'abcdefghijklmnopqrstuvwxyz0123456789'[b % 36]).join('');
const prettyModel = (m = '') => {
  const c = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(m);
  return c ? `${c[1][0].toUpperCase()}${c[1].slice(1)} ${c[2]}${c[3] ? `.${c[3]}` : ''}` : m.replace(/\[.*\]$/, '').replace(/^gpt/i, 'GPT');
};
const ICON = (d) => {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
};
const ICONS = {
  clean: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5',
  min: 'M5 12h14',
  max: 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5',
  restore: 'M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5',
  close: 'M6 6l12 12M18 6 6 18',
};

/**
 * ctx: {
 *   server(refresh): Promise<{base, token} | null>   the helper's server (refresh: it stopped, ask the helper again)
 *   context(): {label, paths} | null                   what the screen shows, and the files that explain it, nearest first
 *   changes(): edits.js createChanges() store | null    where "Add to changes" puts an answer's edit (null: the branch
 *                                                       shown is a stable one and no feature branch is picked yet)
 *   chooseBranch(anchor): Promise<store | null>         asks which feature branch takes changes (an existing or new one)
 *   baseText(store, path), viewText(path): Promise<text | null>   the file on that store's branch / the branch shown
 *   viewBranch(): name of the branch shown
 *   openChanges()                                       shows the changes kept so far
 *   read(path): Promise<string | null>                 a file at the version shown
 *   paths(): string[]                                  every file of the project
 *   project(): {key, name, branch}
 *   resolveRef(text): {path, line} | null              orders.xml:12 -> the file it names
 *   openRef({path, line})
 *   setupUrl: string | null                            where the helper is installed from
 *   prefs: {get, set}
 *   onToggle(open)
 * }
 */
export function createAsk(ctx) {
  const { prefs } = ctx;
  let status = null;          // {providers} once the server answered; {problem: 'helper' | 'old' | message}
  let chat = null;            // {id, turns: [{q, label, answers: {provider: {text, model, ms, error, stopped}}}]}
  let chatKey = null;
  let extras = [];            // [{path, text?}] added by hand
  let tagged = [];            // the owner's other repositories tagged (@name): their files go too
  let repoNames = null;       // Promise<[name]> of the owner's repositories, listed once
  let autoOff = false;
  const running = new Map();  // provider -> AbortController
  const views = new WeakMap(); // answer -> {md, foot}
  let mode = prefs.get('ask.mode') || 'normal';
  if (mode === 'min') mode = 'normal';
  let geo = null;
  try { geo = JSON.parse(prefs.get('ask.geo') || 'null'); } catch { /* none */ }
  const narrow = window.matchMedia('(max-width: 700px)');

  // ---------------------------------------------------------------- the window

  // who answers: each assistant ticked, with its own model (both ticked: answers side by side)
  const picks = h('div.ask-picks');
  let installFor = '';   // an assistant not installed, whose setup is shown
  const effortSel = h('select.ask-effort', { title: 'How much it thinks before answering: higher is slower, for harder questions' },
    [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']].map(([v, t]) => h('option', { value: v }, t)));
  effortSel.value = prefs.get('ask.effort') || 'low';
  const effort = () => effortSel.value;
  const dot = h('span.ask-dot', { hidden: true });
  const btn = (icon, title, onclick) => h('button.icon-btn.ask-btn', { title, onclick: (e) => { e.stopPropagation(); onclick(); } }, ICON(ICONS[icon]));
  const maxBtn = btn('max', 'Maximize', () => setMode(mode === 'max' ? 'normal' : 'max'));
  const head = h('div.ask-head',
    h('strong.ask-title', 'Ask'), dot, picks, effortSel, h('span.spacer'),
    btn('clean', 'Clean session: forget this conversation and start over', newChat), btn('min', 'Minimize', () => setMode('min')), maxBtn, btn('close', 'Close', close));
  const log = h('div.ask-log');
  const chips = h('div.ask-chips');
  const taskHint = h('div.ask-task-hint', { hidden: true });
  const input = h('textarea.ask-input', { rows: 1, placeholder: 'Ask a question, or describe a change', spellcheck: 'true' });
  const sendBtn = h('button.ask-send', { type: 'submit', title: 'Send (Enter)' }, 'Send');
  const form = h('form.ask-form', { onsubmit: (e) => { e.preventDefault(); if (running.size) stop(); else send(input.value); } }, input, sendBtn);
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => { attach([...fileInput.files]); fileInput.value = ''; } });
  const edges = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].map((d) => h(`div.ask-edge.ask-edge-${d}`, { onpointerdown: (e) => resize(e, d) }));
  const el = h('div.ask', { hidden: true, role: 'dialog', 'aria-label': 'Ask' }, head, log, h('div.ask-foot', chips, taskHint, form), fileInput, edges);
  document.body.append(el);

  head.addEventListener('pointerdown', drag);
  head.addEventListener('dblclick', (e) => { if (!e.target.closest('button, select, label')) setMode(mode === 'max' ? 'normal' : 'max'); });
  head.addEventListener('click', (e) => { if (mode === 'min' && !e.target.closest('button, select, label')) setMode('normal'); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); if (!running.size) send(input.value); }
    if (e.key === 'Escape') { e.stopPropagation(); if (running.size) stop(); else close(); }
  });
  input.addEventListener('input', (e) => {
    grow();
    paintTaskHint();
    // "@" at the start or after a space: pick one of the owner's repositories to tag
    const at = input.selectionStart;
    if (ctx.repos && e.inputType === 'insertText' && e.data === '@' && (at === 1 || /\s/.test(input.value[at - 2]))) tagRepo(at);
  });
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') e.stopPropagation(); });
  el.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('Files')) { e.preventDefault(); el.classList.add('dropping'); } });
  el.addEventListener('dragleave', (e) => { if (!el.contains(e.relatedTarget)) el.classList.remove('dropping'); });
  el.addEventListener('drop', (e) => { e.preventDefault(); el.classList.remove('dropping'); attach([...e.dataTransfer.files]); });
  effortSel.onchange = () => { prefs.set('ask.effort', effort()); warm(); render(); };
  window.addEventListener('resize', place);
  narrow.addEventListener('change', place);

  function grow() {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 180)}px`;
  }

  // ---------------------------------------------------------------- size and place

  const bars = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--bars')) || 48;

  function clampGeo(g) {
    const top = bars() + 8;
    const w = Math.max(MIN_W, Math.min(g.w, window.innerWidth - 16));
    const hgt = Math.max(MIN_H, Math.min(g.h, window.innerHeight - top - 8));
    return { w, h: hgt, x: Math.max(8, Math.min(g.x, window.innerWidth - w - 8)), y: Math.max(top, Math.min(g.y, window.innerHeight - hgt - 8)) };
  }

  function defaultGeo() {
    const w = Math.min(460, window.innerWidth - 32);
    const hgt = Math.min(640, window.innerHeight - bars() - 32);
    return { w, h: hgt, x: window.innerWidth - w - 16, y: window.innerHeight - hgt - 16 };
  }

  function place() {
    el.dataset.mode = mode;
    el.classList.toggle('sheet', narrow.matches);
    maxBtn.replaceChildren(ICON(ICONS[mode === 'max' ? 'restore' : 'max']));
    maxBtn.title = mode === 'max' ? 'Restore' : 'Maximize';
    if (mode !== 'normal' || narrow.matches) {
      el.style.left = el.style.top = el.style.width = el.style.height = '';
      return;
    }
    geo = clampGeo(geo || defaultGeo());
    Object.assign(el.style, { left: `${geo.x}px`, top: `${geo.y}px`, width: `${geo.w}px`, height: `${geo.h}px` });
  }

  function setMode(m) {
    mode = m;
    prefs.set('ask.mode', m === 'min' ? 'normal' : m);
    place();
    if (m !== 'min') { scrollDown(true); input.focus(); }
  }

  function drag(e) {
    if (e.button !== 0 || mode !== 'normal' || narrow.matches || e.target.closest('button, select, label, input, .ask-menu')) return;
    e.preventDefault();
    const start = { ...geo };
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev) => {
      geo = clampGeo({ ...start, x: start.x + ev.clientX - sx, y: start.y + ev.clientY - sy });
      place();
    };
    track(move);
  }

  function resize(e, dir) {
    if (e.button !== 0 || mode !== 'normal' || narrow.matches) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { ...geo };
    const sx = e.clientX;
    const sy = e.clientY;
    const move = (ev) => {
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      let { x, y, w, h: hgt } = start;
      if (dir.includes('e')) w = start.w + dx;
      if (dir.includes('s')) hgt = start.h + dy;
      if (dir.includes('w')) { w = Math.max(MIN_W, start.w - dx); x = start.x + start.w - w; }
      if (dir.includes('n')) { hgt = Math.max(MIN_H, start.h - dy); y = start.y + start.h - hgt; }
      geo = clampGeo({ x, y, w, h: hgt });
      place();
    };
    track(move);
  }

  function track(move) {
    document.body.classList.add('ask-moving');
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', () => {
      document.removeEventListener('pointermove', move);
      document.body.classList.remove('ask-moving');
      prefs.set('ask.geo', JSON.stringify(geo));
    }, { once: true });
  }

  // ---------------------------------------------------------------- the helper's server

  async function call(path, body, signal, retry = true) {
    const s = await ctx.server(!retry);
    if (!s) throw Object.assign(new Error('helper'), { problem: 'helper' });
    try {
      return await fetch(s.base + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(s.token ? { 'X-MFV-Token': s.token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal,
      });
    } catch (e) {
      // the server stopped (it does after 30 idle minutes): the helper starts another
      if (e.name === 'AbortError' || !retry) throw e;
      return call(path, body, signal, false);
    }
  }

  async function check() {
    try {
      const r = await call('/api/ai');
      status = r.status === 404 ? { problem: 'old' } : r.ok ? await r.json() : { problem: `The helper answered ${r.status}.` };
    } catch (e) {
      status = { problem: e.problem || 'helper' };
    }
    fillProviders();
  }

  const installed = () => (status?.providers || []).filter((p) => p.installed);

  const modelOf = (id) => prefs.get(`ask.model.${id}`) || '';

  // An alias (opus, or Default) is whichever model is latest: the exact one it answered with last, to name it by
  const isAlias = (model) => !/^(claude|gpt|o\d)/i.test(model || '');
  function resolved(provider, model, exact) {
    if (!exact || !isAlias(model) || exact === model) return;
    const key = `ask.resolved.${provider}.${model || 'default'}`;
    if (prefs.get(key) !== exact) { prefs.set(key, exact); fillProviders(); }
  }
  const modelName = (p, m) => {
    const exact = isAlias(m.id) && prefs.get(`ask.resolved.${p.id}.${m.id || 'default'}`);
    if (!exact) return m.name;
    return m.id ? `${prettyModel(exact)} (latest)` : `${m.name} (${prettyModel(exact)})`;
  };
  // full model names typed in (Claude Code takes any, with no list of them to offer)
  const extraOf = (id) => { try { return JSON.parse(prefs.get(`ask.models.${id}`) || '[]'); } catch { return []; } };
  const modelsOf = (p) => [...(p.models?.length ? p.models : [{ id: '', name: 'Default' }]),
    ...extraOf(p.id).filter((id) => !(p.models || []).some((m) => m.id === id)).map((id) => ({ id, name: prettyModel(id) }))];

  /** Whether an assistant answers: ticked before, else (first use) the one picked last, or both when they were. */
  const isOn = (id) => {
    const v = prefs.get(`ask.on.${id}`);
    if (v) return v === '1';
    return prefs.get('ask.both') === '1' || prefs.get('ask.provider') === id || (!prefs.get('ask.provider') && installed()[0]?.id === id);
  };

  /**
   * One list of every assistant's models, each with a tick: one model per assistant, so two at most when both are
   * installed (answers side by side). Ticking another model of a ticked assistant switches to it; the last one
   * ticked stays. Codex's models are the account's, known once it runs.
   */
  const pickBtn = h('button.ask-provider', { type: 'button', title: 'Who answers, with which model: tick one, or one of each assistant to compare. Change it any time, the conversation goes on' });
  const menu = h('div.ask-menu', { hidden: true, role: 'listbox', 'aria-multiselectable': 'true' });
  picks.append(pickBtn, menu);
  pickBtn.onclick = (e) => {
    e.stopPropagation();
    if (!menu.hidden) return closeMenu();
    // opening the list starts Codex, which then names its models
    warm(installed().filter((p) => (p.models?.length || 0) < 2 && !isOn(p.id)).map((p) => ({ id: p.id, model: '' })));
    menu.hidden = false;
    menu.querySelector('.ask-menu-row.on')?.scrollIntoView({ block: 'nearest' });
    setTimeout(() => document.addEventListener('pointerdown', away, true));
  };
  const away = (e) => { if (!picks.contains(e.target)) closeMenu(); };
  function closeMenu() { menu.hidden = true; document.removeEventListener('pointerdown', away, true); }
  menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); closeMenu(); pickBtn.focus(); } });

  function toggle(p, model) {
    const ready = installed();
    if (isOn(p.id) && (modelOf(p.id) || p.models?.[0]?.id || '') === model) {
      if (!ready.some((x) => x.id !== p.id && isOn(x.id))) return;   // the last one stays
      prefs.set(`ask.on.${p.id}`, '0');
    } else {
      prefs.set(`ask.model.${p.id}`, model);
      prefs.set(`ask.on.${p.id}`, '1');
    }
    fillProviders();
    warm();
    render();
  }

  function fillProviders() {
    const list = status?.providers || [];
    const ready = installed();
    if (ready.length && !ready.some((p) => isOn(p.id))) prefs.set(`ask.on.${ready[0].id}`, '1');
    const rows = [];
    for (const p of list) {
      rows.push(h('div.ask-menu-group', p.name));
      if (!p.installed) {
        rows.push(h('button.ask-menu-row.ask-menu-add', { type: 'button', onclick: () => { closeMenu(); installFor = p.id; render(); } }, 'Not installed: how to add it'));
        continue;
      }
      const current = modelOf(p.id) || p.models?.[0]?.id || '';
      for (const m of modelsOf(p)) {
        const on = isOn(p.id) && current === m.id;
        rows.push(h(`button.ask-menu-row${on ? '.on' : ''}`, { type: 'button', role: 'option', 'aria-selected': String(on), title: m.id || undefined, onclick: () => toggle(p, m.id) },
          h('input', { type: 'checkbox', checked: on, tabindex: -1, 'aria-hidden': 'true' }), `${p.name} · ${modelName(p, m)}`));
      }
      if (p.id === 'claude') rows.push(otherModel(p));
    }
    menu.replaceChildren(...rows);
    const who = chosen().map(({ id, model }) => {
      const p = list.find((x) => x.id === id);
      const m = modelsOf(p).find((x) => x.id === model) || { id: '', name: 'Default' };
      return { p, name: modelName(p, m) };
    });
    pickBtn.textContent = who.length > 1 ? who.map((w) => w.name).join(' + ') : who.length ? `${who[0].p.name} · ${who[0].name}` : 'Choose who answers';
    pickBtn.setAttribute('aria-label', who.map((w) => `${w.p.name} ${w.name}`).join(' and ') || 'Choose who answers');
    picks.hidden = !list.length;
  }

  /** "Other model…": a full model name (claude-opus-5-5), kept in the list and picked. */
  function otherModel(p) {
    const row = h('button.ask-menu-row.ask-menu-add', { type: 'button' }, 'Other model…');
    row.onclick = () => {
      const input = h('input.ask-model-input.mono', { placeholder: 'Full model name, e.g. claude-opus-5-5', spellcheck: 'false', 'aria-label': 'Model name' });
      input.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === 'Escape') return fillProviders();
        if (e.key !== 'Enter') return;
        const id = input.value.trim();
        if (!/^[\w.:\[\]-]{1,80}$/.test(id)) { input.setCustomValidity('Not a model name'); input.reportValidity(); return; }
        prefs.set(`ask.models.${p.id}`, JSON.stringify([...new Set([...extraOf(p.id), id])]));
        prefs.set(`ask.on.${p.id}`, '0');   // so toggle ticks it
        toggle(p, id);
      };
      row.replaceWith(input);
      input.focus();
    };
    return row;
  }

  /** Who answers the next question, with which model: [{id, model}]. */
  function chosen() {
    return installed().filter((p) => isOn(p.id)).map((p) => ({ id: p.id, model: modelOf(p.id) || p.models?.[0]?.id || '' }));
  }

  function warm(which = chosen()) {
    for (const { id, model } of which) {
      call('/api/ai/warm', { provider: id, chat: chat.id, model, effort: effort() }).then((r) => r.json()).then((r) => {
        const p = status?.providers?.find((x) => x.id === id);
        if (p && r.models && JSON.stringify(r.models) !== JSON.stringify(p.models)) { p.models = r.models; fillProviders(); }
      }).catch(() => {});
    }
  }

  // ---------------------------------------------------------------- the conversation

  function load() {
    const { key } = ctx.project();
    if (chat && chatKey === key) return;
    chatKey = key;
    extras = [];
    tagged = [];
    repoNames = null;   // another project: another owner, maybe
    try { chat = JSON.parse(localStorage.getItem(`mfv.ask.${key}`) || 'null'); } catch { chat = null; }
    if (!chat?.id) chat = { id: randomId(), turns: [] };
  }

  function save() {
    const turns = chat.turns.slice(-30).map((t) => ({
      q: t.q, label: t.label, task: t.task,
      answers: Object.fromEntries(Object.entries(t.answers).map(([p, a]) => [p, { text: a.text, model: a.model, ms: a.ms, error: a.error, stopped: a.stopped }])),
    }));
    // kept in this browser until Clean session: the conversation goes on across flows, reloads and panels
    try { localStorage.setItem(`mfv.ask.${chatKey}`, JSON.stringify({ id: chat.id, turns })); } catch { /* full */ }
  }

  function newChat() {
    stop();
    for (const p of installed()) call('/api/ai/stop', { provider: p.id, chat: chat.id }).catch(() => {});
    chat = { id: randomId(), turns: [] };
    save();
    render();
    warm();
    input.focus();
  }

  /** What the model sees: the files of what is open (nearest first, within a budget), then the ones added by hand. */
  async function gather() {
    const files = [];
    let budget = AUTO_BUDGET;
    for (const path of autoOff ? [] : ctx.context()?.paths || []) {
      const text = await ctx.read(path);
      if (text == null || text.length > budget) continue;
      budget -= text.length;
      files.push({ path, text });
    }
    for (const x of extras) {
      const text = x.text ?? await ctx.read(x.path);
      if (text != null && !files.some((f) => f.path === x.path)) files.push({ path: x.path, text: text.slice(0, FILE_MAX) });
    }
    if (tagged.length) {
      for (const f of await (ctx.repos?.files(tagged) ?? Promise.resolve([])).catch(() => [])) if (!files.some((x) => x.path === f.path)) files.push(f);
    }
    return files;
  }

  function contextLabel() {
    const parts = [];
    const auto = !autoOff && ctx.context();
    if (auto) parts.push(auto.label);
    parts.push(...extras.map((x) => x.path.split('/').pop()), ...tagged.map((n) => `@${n}`));
    return parts.join(', ');
  }

  /** The conversation so far as one assistant answered it (a new chat process is told it). */
  function historyFor(id) {
    return chat.turns.filter((t) => !t.task).flatMap((t) => {
      const a = (t.answers[id] || Object.values(t.answers)[0]);
      return [{ role: 'user', text: t.q }, ...(a?.text ? [{ role: 'assistant', text: a.text }] : [])];
    });
  }

  // While the window is open (or a bar), the files of what is on screen go to the chat before the question: the
  // model has read them, and the provider has them cached, by the time it is asked. One short "OK" turn, and only
  // when those files changed (another flow, step or model); a question asked meanwhile waits for it on the helper.
  let primeTimer = 0;
  const primed = new Map();   // `${chat}|${provider}|${model}` -> the files last handed over
  function prime() {
    clearTimeout(primeTimer);
    primeTimer = setTimeout(async () => {
      if (el.hidden || running.size || !status?.providers || !chat) return;
      const files = await gather();
      if (!files.length) return;
      const sig = files.map((f) => `${f.path}:${f.text.length}:${hashOf(f.text)}`).join('|');
      const { name, branch } = ctx.project();
      for (const { id, model } of chosen()) {
        const key = `${chat.id}|${id}|${model}|${effort()}`;
        if (primed.get(key) === sig) continue;
        primed.set(key, sig);
        call('/api/ai/prime', { provider: id, chat: chat.id, model, effort: effort(), files, history: historyFor(id), project: { name, branch } })
          .then((r) => r.json()).then((r) => { if (!r.ok) primed.delete(key); })
          .catch(() => primed.delete(key));
      }
    }, 600);
  }

  /** Under the question: it runs as a branch task, or it reads like one but will not, with words that do. */
  function paintTaskHint() {
    const r = ctx.branchTask?.hint(input.value);
    taskHint.hidden = !r;
    if (!r) return taskHint.replaceChildren();
    if (r.task) return taskHint.replaceChildren(h('span', r.label || 'Runs as a branch task'));
    const use = () => { input.value = r.example; grow(); paintTaskHint(); input.focus(); };
    taskHint.replaceChildren(h('span.muted', 'Goes to the assistant as a question. As a branch task: '),
      h('button.link.mono', { title: r.ready ? 'Use these words' : 'Use these words, then name the branch', onclick: use }, r.example));
  }

  let sending = false;   // from Enter to the answers starting: a second Enter meanwhile is not a second question

  /** fromInput: the text is the box's (cleared once sent). -> whether it was taken (a task, or a question sent). */
  async function send(raw, { asQuestion = false, fromInput = true } = {}) {
    const text = raw.trim();
    const who = chosen();
    if (!text || running.size || sending) return false;
    const clear = () => { if (fromInput) { input.value = ''; grow(); paintTaskHint(); } };
    // a branch task ("create a branch from X, pull Y, ..."): run by the viewer, not answered by a model
    const task = !asQuestion && ctx.branchTask?.parse(text);
    if (task) {
      chat.turns.push({ q: text, task, answers: {} });
      clear();
      render();
      scrollDown(true);
      save();
      return true;
    }
    if (!who.length) return false;
    sending = true;
    let turn;
    let body;
    try {
      await tagTyped(text);
      turn = { q: text, label: contextLabel(), answers: Object.fromEntries(who.map((p) => [p.id, { text: '', streaming: true }])) };
      const history = historyFor(who[0].id);
      chat.turns.push(turn);
      clear();
      render();
      scrollDown(true);
      const files = await gather();
      const { name, branch } = ctx.project();
      // where the developer is (the step selected): said to the model, not shown
      const note = !autoOff && ctx.context()?.note;
      body = { text: note ? `${note}\n\n${text}` : text, files, history, project: { name, branch } };
    } finally {
      sending = false;
    }
    await Promise.all(who.map((p) => answer(p.id, turn.answers[p.id], { ...body, model: p.model, effort: effort() })));
    save();
    return true;
  }

  async function answer(provider, a, body) {
    const ctrl = new AbortController();
    running.set(provider, ctrl);
    busy();
    try {
      const r = await call('/api/ai/ask', { ...body, provider, chat: chat.id }, ctrl.signal);
      if (r.status === 404) throw Object.assign(new Error('old'), { problem: 'old' });
      if (!r.ok) throw new Error(`The helper answered ${r.status}.`);
      await readEvents(r, (ev) => { event(a, ev); if (ev.type === 'start') resolved(provider, body.model, ev.model); });
      if (a.ms == null && !a.error) a.error = 'The answer stopped before it was complete.';
    } catch (e) {
      if (e.name === 'AbortError') a.stopped = true;
      else if (e.problem) { status = { problem: e.problem }; render(); }
      else a.error = e.message;
    } finally {
      a.streaming = false;
      running.delete(provider);
      paint(a);
      busy();
    }
  }

  /** The helper's answer events, one JSON object a line, as they arrive. */
  async function readEvents(r, onEvent) {
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      for (let i; (i = buf.indexOf('\n')) >= 0;) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (line.trim()) onEvent(JSON.parse(line));
      }
    }
  }

  /**
   * One question outside the conversation (a merge conflict, say), to the assistant chosen in the window (the first,
   * when both are), with its model and effort. chatId: a chat of the caller's own. -> {text, model, provider, error}
   */
  /** fast: the quickest model of the assistant, least effort (inline suggestions); signal: to stop it. */
  async function run({ chat: chatId, text, files = [], fast = false, signal }) {
    if (!status || status.problem) await check();
    const problems = { helper: 'Ask needs the helper (setup page).', old: 'Ask needs a newer helper (setup page).' };
    if (status?.problem) return { error: problems[status.problem] || status.problem };
    const who = chosen()[0];
    if (!who) return { error: 'Install Claude Code or Codex to get suggestions (see Ask).' };
    const out = { text: '', model: '', provider: providerName(who.id) };
    try {
      const { name, branch } = ctx.project();
      const model = fast && who.id === 'claude' ? 'haiku' : who.model;
      const r = await call('/api/ai/ask', { provider: who.id, model, effort: fast ? 'low' : effort(), chat: chatId, text, files, history: [], project: { name, branch } }, signal);
      if (!r.ok) return { error: `The helper answered ${r.status}.` };
      await readEvents(r, (ev) => {
        if (ev.type === 'text') out.text += ev.text;
        else if (ev.type === 'start') out.model = prettyModel(ev.model) || out.model;
        else if (ev.type === 'error') out.error = ev.message;
      });
    } catch (e) {
      out.error = e.message;
    }
    return out;
  }

  function event(a, ev) {
    if (ev.type === 'start') a.model = ev.model;
    else if (ev.type === 'text') a.text += ev.text;
    else if (ev.type === 'done') a.ms = ev.ms;
    else if (ev.type === 'error') a.error = ev.message;
    schedule(a);
  }

  function stop() {
    for (const [p, ctrl] of running) {
      ctrl.abort();
      call('/api/ai/stop', { provider: p, chat: chat.id }).catch(() => {});
    }
  }

  function busy() {
    const on = running.size > 0;
    sendBtn.textContent = on ? 'Stop' : 'Send';
    sendBtn.title = on ? 'Stop (Esc)' : 'Send (Enter)';
    sendBtn.classList.toggle('stop', on);
    dot.hidden = !on;
  }

  // ---------------------------------------------------------------- drawing

  const pending = new Set();
  let frame = 0;
  function schedule(a) {
    pending.add(a);
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const stick = nearBottom();
      for (const x of pending) paint(x);
      pending.clear();
      if (stick) scrollDown();
    });
  }

  const nearBottom = () => log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  function scrollDown(force) {
    if (force || nearBottom()) log.scrollTop = log.scrollHeight;
  }

  const copy = (text) => navigator.clipboard?.writeText(text);
  const mdOpts = {
    ref: ctx.resolveRef,
    onRef: (r) => { if (mode === 'max') setMode('normal'); ctx.openRef(r); },
    copy,
    edit: (path, body, closed) => editCard(path, body, closed),
    diagram: renderDiagram,
  };

  // ---------------------------------------------------------------- an answer's change to a file

  /** An edit block: the change it makes to the branch's file (with the changes kept so far), and Add to changes. */
  function editCard(path, body, closed) {
    const head = h('div.ask-edit-head', h('span.ask-edit-path', { title: path }, path.split('/').pop()));
    const card = h('div.ask-edit', head);
    if (!closed) { head.append(h('span.muted', 'writing…')); return card; }
    if (!ctx.changes) { card.append(h('pre.code', h('code', body))); return card; }
    fillEdit(card, head, path, body);
    return card;
  }

  async function fillEdit(card, head, path, body) {
    const store = ctx.changes();   // null: a stable branch with no feature branch picked yet
    const id = hashOf(`${path}\n${body}`);
    const pairs = parseEdit(body);
    const away = store && store.branch !== ctx.viewBranch?.();
    // where the change goes, when that is not the branch on screen: click to pick another
    const target = () => (away ? h('button.ask-edit-branch', {
      title: `Changes go to ${store.branch}, not to ${ctx.viewBranch()}. Click to pick another branch.`,
      onclick: async (e) => { if (await ctx.chooseBranch(e.currentTarget)) paint(null); },
    }, `→ ${store.branch}`) : null);
    if (store?.applied(id)) {
      head.append(...[h('span.ask-edit-state', 'Added'), target(), h('span.spacer'), h('button', { onclick: () => ctx.openChanges() }, 'Changes')].filter(Boolean));
      return;
    }
    const kept = store?.textOf(path);
    const base = kept !== undefined ? kept : await (store ? ctx.baseText(store, path) : ctx.viewText(path));
    const r = applyEdit(base, pairs);
    if (r.error) {
      head.append(...[h('span.ask-edit-error', r.error), target()].filter(Boolean));
      card.append(h('details', h('summary.muted', 'The change as written'), h('pre.code', h('code', body))));
      return;
    }
    const { add, del } = countChanges(base, r.text);
    const lines = unifiedDiff(path, base, r.text, 2).split('\n').filter((l) => l && !/^(diff |--- |\+\+\+ |new file|deleted file|\\ )/.test(l));
    const problem = h('span.ask-edit-error');
    const add_ = h('button.ask-edit-add', {
      title: store ? `Keep this change for ${store.branch} in this browser: see it on the canvas, then push it`
        : `${ctx.viewBranch?.() || 'This'} is a stable branch: pick or create the feature branch that takes changes`,
      onclick: async () => {
        const into = store || await ctx.chooseBranch(add_);
        if (!into) return;
        // the feature branch's own file, which may differ from the one on screen
        const own = into.textOf(path);
        const from = own !== undefined ? own : await ctx.baseText(into, path);
        const done = from === base ? r : applyEdit(from, pairs);
        if (done.error) { problem.textContent = `On ${into.branch}: ${done.error}`; return; }
        into.set(path, from, done.text, id);
        paint(null);
      },
    }, 'Add to changes');
    head.append(...[h('span.ask-edit-count', h('span.add', `+${add}`), ' ', h('span.del', `−${del}`)), target(), problem, h('span.spacer'), add_].filter(Boolean));
    card.append(h('pre.ask-edit-diff', lines.map((l) => h(`div${l[0] === '+' ? '.add' : l[0] === '-' ? '.del' : l[0] === '@' ? '.at' : ''}`, l[0] === '@' ? '⋯' : l))));
  }

  function paint(a) {
    if (a === null) return render();   // every answer: what was added changes how the edit cards read
    const v = views.get(a);
    if (!v) return;
    v.md.replaceChildren(...(a.text ? renderMarkdown(a.text, mdOpts) : a.streaming ? [h('span.ask-typing', h('i'), h('i'), h('i'))] : []));
    const notes = [];
    if (a.error) notes.push(h('div.ask-error', a.error));
    if (a.stopped) notes.push(h('span.muted', 'Stopped'));
    const meta = [prettyModel(a.model), a.ms != null ? `${(a.ms / 1000).toFixed(1)} s` : ''].filter(Boolean).join(' · ');
    v.foot.replaceChildren(...notes, h('span.muted', meta),
      ...(a.text && !a.streaming ? [h('button.ask-copy', { title: 'Copy the answer as Markdown', onclick: () => copy(a.text) }, 'Copy')] : []));
  }

  const providerName = (id) => (status?.providers || []).find((p) => p.id === id)?.name || INSTALL[id]?.name || id;

  function turnView(t) {
    if (t.task) {
      // asked as a question after all: the turn goes, and the model answers it
      const asQuestion = async () => {
        const i = chat.turns.indexOf(t);
        if (i < 0 || running.size || sending || !chosen().length) return;
        chat.turns.splice(i, 1);
        if (!await send(t.q, { asQuestion: true, fromInput: false })) { chat.turns.splice(i, 0, t); render(); }
      };
      return h('div.ask-turn',
        h('div.ask-q', h('div.ask-q-text', t.q)),
        ctx.branchTask?.view(t.task, asQuestion) || h('p.muted', 'Branch tasks need a branch view.'));
    }
    const ids = Object.keys(t.answers);
    return h('div.ask-turn',
      h('div.ask-q', h('div.ask-q-text', t.q), t.label ? h('div.ask-q-ctx', t.label) : null),
      h(`div.ask-answers${ids.length > 1 ? '.two' : ''}`, ids.map((id) => {
        const a = t.answers[id];
        const v = { md: h('div.md'), foot: h('div.ask-a-foot') };
        views.set(a, v);
        paint(a);
        return h('div.ask-a', h('div.ask-a-who', providerName(id)), v.md, v.foot);
      })));
  }

  function installView(id) {
    const x = INSTALL[id];
    return h('div.ask-install',
      h('p', `${x.name} answers from this computer, with your own ${id === 'codex' ? 'ChatGPT' : 'Claude'} account. Install it:`),
      x.steps.map(([os, cmd]) => h('div.ask-cmd', h('span.muted', os), h('pre.code', h('code', cmd)))),
      h('p', 'Then run ', h('code', x.signIn), ' once in a terminal and sign in. ', x.note || '', ' ',
        h('a', { href: x.docs, target: '_blank', rel: 'noopener noreferrer' }, 'Instructions')),
      h('p.muted', 'Ask finds it the next time it opens.'));
  }

  function problemView() {
    const link = ctx.setupUrl && h('a', { href: ctx.setupUrl, target: '_blank', rel: 'noopener' }, 'Set up the helper');
    if (status.problem === 'helper') return h('div.ask-empty', h('p', 'Ask runs Claude Code or Codex on this computer through the local helper.'), link);
    if (status.problem === 'old') return h('div.ask-empty', h('p', 'Update the local helper to ask questions here.'), link);
    return h('div.ask-empty', h('p.ask-error', status.problem));
  }

  function emptyView() {
    const c = ctx.context();
    const flow = /^This flow: (.+)$/.exec(c?.label || '')?.[1];
    const step = /^This (step|configuration|script|file): /.exec(c?.label || '')?.[1];
    // a question or two, and a change: answers can be edits, added to changes and pushed from here
    const ideas = flow ? [`Explain ${flow} and how it works`, `What can fail in ${flow}, and where do the errors go?`, `Log the errors ${flow} can raise`]
      : step ? [`Explain this ${step} and what depends on it`, `Improve this ${step}`]
        : ['Explain what this application does', 'Which systems does it call, and how?'];
    return h('div.ask-empty', ideas.map((q) => h('button.ask-idea', { onclick: () => send(q) }, q)));
  }

  function renderChips() {
    const c = ctx.context();
    const auto = c && h(`button.ask-chip.auto${autoOff ? '.off' : ''}`, {
      title: `${autoOff ? 'Not sent. Click to send' : 'Sent with each question. Click to leave out'}:\n${c.paths.join('\n')}`,
      onclick: () => { autoOff = !autoOff; renderChips(); },
    }, c.label, h('span.muted', ` · ${c.paths.length} ${c.paths.length === 1 ? 'file' : 'files'}`));
    const added = extras.map((x, i) => h('span.ask-chip', { title: x.path }, x.path.split('/').pop(),
      h('button.ask-chip-x', { title: 'Remove', onclick: () => { extras.splice(i, 1); renderChips(); } }, '×')));
    const add = h('button.ask-add', { title: 'Add a file to what is sent' }, '+ File');
    add.onclick = async () => {
      const picked = await pickFile(add, { paths: ctx.paths(), extra: [{ value: LOCAL, label: 'A file from this computer…' }] });
      if (picked === LOCAL) fileInput.click();
      else if (picked && !extras.some((x) => x.path === picked)) { extras.push({ path: picked }); renderChips(); }
    };
    const repos = tagged.map((n, i) => h('span.ask-chip.repo', { title: `${n}: its flows, properties and pom go with each question, with how it and this app call each other` }, `@${n}`,
      h('button.ask-chip-x', { title: 'Remove', onclick: () => { tagged.splice(i, 1); renderChips(); } }, '×')));
    const addRepo = ctx.repos && h('button.ask-add', { title: 'Add another repository of this owner: its files go with each question', onclick: () => tagRepo(0) }, '+ Repo');
    chips.replaceChildren(...[auto, ...added, ...repos, add, addRepo].filter(Boolean));
    prime();   // what is sent changed, or may have
  }

  /**
   * Tag one of the owner's repositories. at: where the "@" just typed ends in the input (0: from the + Repo button);
   * the name picked takes its place there.
   */
  async function tagRepo(at) {
    repoNames ??= ctx.repos.names().catch((e) => { repoNames = null; throw e; });
    let names;
    try { names = await repoNames; } catch { return; }
    const self = ctx.project().name.toLowerCase();
    const picked = await pickRepo(at ? input : chips.querySelector('.ask-add:last-child') || input, { names: names.filter((n) => n.toLowerCase() !== self && !tagged.includes(n)) });
    if (at) {
      const text = picked ? `@${picked} ` : '@';
      input.value = input.value.slice(0, at - 1) + text + input.value.slice(at);
      input.setSelectionRange(at - 1 + text.length, at - 1 + text.length);
      grow();
    }
    input.focus();
    if (picked && !tagged.includes(picked)) { tagged.push(picked); renderChips(); }
  }
  /** @names typed in full (without the picker) that are the owner's repositories: tagged too. */
  async function tagTyped(text) {
    if (!ctx.repos || !/@[\w.-]/.test(text)) return;
    repoNames ??= ctx.repos.names().catch((e) => { repoNames = null; throw e; });
    const names = await repoNames.catch(() => []);
    const byName = new Map(names.map((n) => [n.toLowerCase(), n]));
    for (const m of text.matchAll(/(?:^|\s)@([\w.-]+)/g)) {
      const n = byName.get(m[1].toLowerCase().replace(/[.]+$/, ''));
      if (n && !tagged.includes(n) && n.toLowerCase() !== ctx.project().name.toLowerCase()) tagged.push(n);
    }
  }

  async function attach(files) {
    for (const f of files) {
      if (f.size > FILE_MAX * 2) continue;
      const text = await f.text();
      if (text.includes('\u0000')) continue;   // not text
      const path = `attached/${f.name}`;
      extras = extras.filter((x) => x.path !== path);
      extras.push({ path, text });
    }
    renderChips();
  }

  function render() {
    const want = chosen();
    const missing = !status?.problem && (installFor || (!want.length && (status?.providers?.[0]?.id || '')));
    installFor = '';
    log.replaceChildren(...(status?.problem ? [problemView()]
      : !status ? [h('div.ask-empty.muted', 'Starting…')]
        : [...chat.turns.map(turnView), ...(missing ? [installView(missing)] : chat.turns.length ? [] : [emptyView()])]));
    input.disabled = sendBtn.disabled = !!status?.problem || !want.length;
    renderChips();
  }

  // ---------------------------------------------------------------- open, close

  async function open() {
    load();
    el.hidden = false;
    if (mode === 'min') mode = 'normal';
    place();
    ctx.onToggle?.(true);
    sessionStorage.setItem('mfv.ask.open', '1');
    render();
    input.focus();
    if (!status || status.problem) await check();
    render();
    scrollDown(true);
    warm();
  }

  function close() {
    el.hidden = true;
    ctx.onToggle?.(false);
    sessionStorage.removeItem('mfv.ask.open');
  }

  return {
    /** A chat of a caller's own (run()'s) is done with: its process on the helper ends now, not ten minutes later. */
    endChat(chatId) { for (const p of installed()) call('/api/ai/stop', { provider: p.id, chat: chatId }).catch(() => {}); },
    toggle: () => (el.hidden || mode === 'min' ? open() : close()),
    open,
    /** Ask about what is selected: the window opens (or comes back from a bar) ready to type. */
    about() {
      if (el.hidden) open();
      else { if (mode === 'min') setMode('normal'); this.refresh(); input.focus(); }
    },
    /** What is open changed (another flow, file or project). */
    refresh() {
      if (el.hidden) return;
      const before = chatKey;
      load();
      if (chatKey !== before) render();
      else if (!chat.turns.length && !status?.problem) render();
      else renderChips();
    },
    wasOpen: () => sessionStorage.getItem('mfv.ask.open') === '1',
    /** Ask about files from elsewhere (the service map's scenario): they replace the last such set, the question waits to be sent. */
    async withFiles(files, question) {
      if (el.hidden) await open();
      else if (mode === 'min') setMode('normal');
      extras = extras.filter((x) => !x.given).concat(files.map((f) => ({ ...f, given: true })));
      input.value = question;
      grow();
      renderChips();
      input.focus();
    },
    run,
    /** Who would answer run(): "Claude Code" or "Codex", or '' when neither can. */
    who: () => { const w = chosen()[0]; return w ? providerName(w.id) : ''; },
    /** Asks the helper which assistants are installed, when not known yet (then who() can say). */
    async ready() { if (!status || status.problem) await check(); },
  };
}
