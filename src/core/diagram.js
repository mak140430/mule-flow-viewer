// Mermaid diagrams in answers (```mermaid blocks), drawn by the Mermaid library bundled in viewer/vendor (an
// extension may not load code from the web). The library (about 6 MB) loads the first time a diagram is drawn, never
// before. Strict mode: Mermaid sanitizes the labels and drops click handlers and scripts, as the text comes from a model.
// Each diagram is drawn once per text and theme: an answer re-renders on every piece that streams in.

import { h } from './dom.js';
import { saveBlob } from './export-image.js';

const LIBRARY = new URL('../../viewer/vendor/mermaid.min.js', import.meta.url).href;
let loading = null;
let theme = null;
const drawn = new Map();   // theme + text -> Promise<svg markup>
let seq = 0;
const FONTS = '"Helvetica Neue", Helvetica, Arial, "Segoe UI", "Noto Sans", sans-serif';

function library() {
  loading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = LIBRARY;
    s.onload = () => (globalThis.mermaid ? resolve(globalThis.mermaid) : reject(new Error('Mermaid did not load.')));
    s.onerror = () => { loading = null; reject(new Error('Mermaid did not load.')); };
    document.head.append(s);
  });
  return loading;
}

// Mermaid measures its labels in the page: in a frame with no size yet (a panel still opening, or closed while the
// viewer loads) every label measures 0 and the diagram collapses to a dot. So it waits for the page to have a size.
const sized = () => innerWidth > 0 && innerHeight > 0;
// (polled: a page in the background gets no resize events, they come with rendering, which it skips)
const laidOut = () => new Promise((resolve) => {
  if (sized()) return resolve();
  const timer = setInterval(() => { if (sized()) { clearInterval(timer); resolve(); } }, 250);
});
const collapsed = (svg) => {
  const box = /viewBox="[-\d.]+ [-\d.]+ ([\d.]+) ([\d.]+)"/.exec(svg);
  return !box || (Number(box[1]) < 20 && Number(box[2]) < 20);
};

// Model output, so drawn with nothing it could restyle or point elsewhere: init directives and front matter go,
// and so do CSS url(...) values (the page would fetch them: an address seen is a visit told)
export function safeDiagram(text) {
  return String(text)
    .replace(/^\s*---\n[\s\S]*?\n---\s*\n/, '')
    .replace(/%%\{[\s\S]*?\}%%/g, '')
    .replace(/url\s*\([^)]*\)/gi, 'none');
}

let queue = Promise.resolve();   // one draw at a time: initialize() is global, and a draw awaits between it and render()
function draw(text, dark) {
  const run = queue.then(() => drawNow(safeDiagram(text), dark));
  queue = run.catch(() => {});
  return run;
}

async function drawNow(text, dark) {
  const mermaid = await library();
  await laidOut();
  const want = dark ? 'dark' : 'default';
  if (theme !== want) {
    // fonts named, not system-ui: a PNG of the diagram is drawn as an image, which knows installed fonts by name only,
    // and its labels must fit the boxes measured here
    // labels wrap at 240px, not 120: hosts and paths have no spaces to wrap at, and would overflow their boxes
    // secure: keys a diagram's own text may not change (Mermaid's own, and the styling ones)
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: want, fontFamily: FONTS, flowchart: { wrappingWidth: 240 },
      maxEdges: 2000, maxTextSize: 200000,
      secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'themeVariables', 'fontFamily', 'altFontFamily', 'darkMode'],
      ...(dark ? { themeVariables: { edgeLabelBackground: '#23262d' } } : {}) });
    theme = want;
  }
  await mermaid.parse(text);
  const { svg } = await mermaid.render(`mfv-diagram-${++seq}`, text);
  return svg;
}

/**
 * The diagram on screen as a PNG file, at twice its size, on the background it is shown on. The page's styles shape
 * its labels (their size, the margins of their paragraphs) and an image has none of them: what they come to on
 * screen is written on each element of the copy drawn.
 */
const TEXT_STYLE = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'margin', 'padding', 'color', 'white-space', 'letter-spacing'];
async function savePng(shown, background) {
  const svg = shown.cloneNode(true);
  const from = [shown, ...shown.querySelectorAll('*')];
  const to = [svg, ...svg.querySelectorAll('*')];
  from.forEach((el, i) => {
    if (!(el.closest('foreignObject') || el.tagName === 'text' || el.tagName === 'tspan' || el === shown)) return;
    const cs = getComputedStyle(el);
    to[i].style.cssText += TEXT_STYLE.map((k) => `${k}: ${cs.getPropertyValue(k)};`).join(' ');
  });
  const [, , w, ht] = (svg.getAttribute('viewBox') || '').split(/\s+/).map(Number);
  if (!(w > 0 && ht > 0)) throw new Error('The diagram has no size.');
  svg.setAttribute('width', w);
  svg.setAttribute('height', ht);
  svg.style.maxWidth = 'none';
  // a data: URL, not a blob: one: the labels are HTML (a foreignObject), which a canvas takes only that way
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
  await img.decode();
  const pad = 16;
  // twice its size, unless that is more than a canvas takes (a side over 32,767 px, or ~268M pixels)
  const scale = Math.min(2, 32767 / (w + pad * 2), 32767 / (ht + pad * 2), Math.sqrt(268e6 / ((w + pad * 2) * (ht + pad * 2))));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil((w + pad * 2) * scale);
  canvas.height = Math.ceil((ht + pad * 2) * scale);
  const g = canvas.getContext('2d');
  if (!g) throw new Error('The diagram is too big for a PNG.');
  g.fillStyle = background;
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.drawImage(img, pad * scale, pad * scale, w * scale, ht * scale);
  const blob = await new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not make the PNG.'))), 'image/png'));
  saveBlob(blob, 'diagram.png');
}

// The diagrams on screen, drawn again in the other theme when it changes (the button, or the system's)
const live = new Map();   // redraw -> whether it is gone (drawn, and no longer in the page)
let watching = false;
function watchTheme() {
  if (watching) return;
  watching = true;
  new MutationObserver(() => {
    for (const redraw of live.keys()) redraw();
  }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
}

/** A diagram for a ```mermaid block, with its text a click away; the text alone when Mermaid cannot draw it. */
export function renderDiagram(text, codeBlock, copy) {
  const view = h('div.md-diagram-view', h('span.muted', 'Drawing…'));
  const code = codeBlock();
  code.hidden = true;
  const toggle = h('button.md-copy', { title: 'Show the diagram’s text', onclick: () => {
    code.hidden = !code.hidden;
    view.hidden = !code.hidden;
    toggle.textContent = code.hidden ? 'Text' : 'Diagram';
  } }, 'Text');
  const save = h('button.md-copy', { title: 'Save the diagram as a PNG image', hidden: true, onclick: async () => {
    try { await savePng(view.querySelector('svg'), getComputedStyle(box).backgroundColor); } catch (e) {
      save.textContent = 'PNG failed';
      save.title = String(e?.message || e);
      setTimeout(() => { save.textContent = 'PNG'; save.title = 'Save the diagram as a PNG image'; }, 4000);
    }
  } }, 'PNG');
  const box = h('div.md-diagram', h('div.md-diagram-actions', toggle, save, copy ? h('button.md-copy', { title: 'Copy the Mermaid text', onclick: () => copy(text) }, 'Copy') : null), view, code);
  let shown = '';
  function redraw() {
    // gone from the page (an answer drawn again, another tab): forgotten
    if (shown && !box.isConnected) { live.delete(redraw); return; }
    const dark = document.documentElement.dataset.theme === 'dark';
    const key = `${dark ? 'd' : 'l'}\n${text}`;
    if (key === shown) return;
    if (!drawn.has(key)) {
      const p = draw(text, dark);
      p.catch(() => {});
      drawn.set(key, p);
      if (drawn.size > 60) drawn.delete(drawn.keys().next().value);   // the oldest drawing goes
    }
    drawn.get(key).then((svg) => {
      if (document.documentElement.dataset.theme !== (dark ? 'dark' : 'light') && shown) return;   // changed again meanwhile
      shown = key;
      view.innerHTML = svg;
      save.hidden = false;
      if (collapsed(svg)) drawn.delete(key);   // drawn anyway; the next render draws it again
    }, (e) => {
      // not a diagram Mermaid can draw: the text, as any code block
      live.delete(redraw);
      box.replaceWith(code);
      code.hidden = false;
      code.title = `Mermaid could not draw this: ${String(e?.message || e).split('\n')[0]}`;
    });
  }
  // an answer is drawn again with each piece that streams in: the diagrams of the earlier drawings are let go
  for (const [r, gone] of live) if (gone()) live.delete(r);
  live.set(redraw, () => !!shown && !box.isConnected);
  watchTheme();
  redraw();
  return box;
}
