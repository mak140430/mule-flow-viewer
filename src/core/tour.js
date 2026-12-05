// A short tour of the viewer: each main part lit in turn, with what it is for. Offered once (a small card that can be
// dismissed), and from ⌘K any time after. Steps whose part is not on screen (a clone has no History) are skipped.

import { h } from './dom.js';

/**
 * steps: [{target: () => Element | null, title, text}]. -> Promise that resolves when the tour ends (done or skipped).
 */
export function runTour(steps) {
  const shown = steps.filter((s) => visible(s.target()));
  if (!shown.length) return Promise.resolve();
  return new Promise((resolve) => {
    let i = 0;
    const light = h('div.tour-light');
    const title = h('strong');
    const text = h('p');
    const count = h('span.muted.tour-count');
    const back = h('button', { onclick: () => go(i - 1) }, 'Back');
    const next = h('button.run-button', { onclick: () => (i === shown.length - 1 ? end() : go(i + 1)) }, 'Next');
    const card = h('div.tour-card', { role: 'dialog', 'aria-modal': 'false', 'aria-live': 'polite' },
      title, text, h('div.tour-actions', count, h('span.spacer'), h('button.link', { onclick: () => end() }, 'Skip tour'), back, next));
    const shade = h('div.tour', { onclick: (e) => { if (e.target === shade) end(); } }, light, card);
    document.body.append(shade);

    function place() {
      const el = shown[i].target();
      // gone meanwhile (the layout changed): the next step that is still there
      if (!visible(el)) { const next = shown.findIndex((x, j) => j > i && visible(x.target())); if (next > 0) go(next); return; }
      const r = el.getBoundingClientRect();
      const pad = 4;
      Object.assign(light.style, { left: `${r.left - pad}px`, top: `${r.top - pad}px`, width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px` });
      // beside what it is about: below if there is room, else above; inside the window
      const cw = card.offsetWidth;
      const ch = card.offsetHeight;
      const big = r.height > innerHeight * 0.5;
      let top = big ? r.top + 24 : r.bottom + 12;
      if (!big && top + ch > innerHeight - 8) top = Math.max(8, r.top - ch - 12);
      let left = big ? r.left + 24 : r.left;
      left = Math.max(8, Math.min(left, innerWidth - cw - 8));
      Object.assign(card.style, { left: `${left}px`, top: `${Math.max(8, Math.min(top, innerHeight - ch - 8))}px` });
    }
    function go(n) {
      i = Math.max(0, Math.min(n, shown.length - 1));
      shown[i].target()?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      title.textContent = shown[i].title;
      text.textContent = shown[i].text;
      count.textContent = `${i + 1} of ${shown.length}`;
      back.hidden = i === 0;
      next.textContent = i === shown.length - 1 ? 'Done' : 'Next';
      place();
      next.focus();
    }
    function key(e) {
      if (e.key === 'Escape') { e.stopPropagation(); end(); }
      else if (e.key === 'ArrowRight') go(i + 1);
      else if (e.key === 'ArrowLeft') go(i - 1);
    }
    function end() {
      shade.remove();
      removeEventListener('resize', place);
      removeEventListener('scroll', place, true);
      observer.disconnect();
      document.removeEventListener('keydown', key, true);
      resolve();
    }
    addEventListener('resize', place);
    addEventListener('scroll', place, true);   // any scrolling box: the light follows what it is on
    const observer = new ResizeObserver(() => place());
    observer.observe(document.body);
    document.addEventListener('keydown', key, true);
    go(0);
  });
}

function visible(el) {
  if (!el || !el.isConnected || el.closest('[hidden]')) return false;
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
}

/** The offer, once: a small card in the corner. onStart() takes the tour; either answer is remembered by onAnswer(). */
export function offerTour({ onStart, onAnswer }) {
  const card = h('div.tour-offer', { role: 'dialog', 'aria-label': 'Tour of the viewer' },
    h('span', 'New here? See what each part of the viewer does.'),
    h('button.run-button', { onclick: () => { card.remove(); onAnswer(); onStart(); } }, 'Take the tour'),
    h('button', { onclick: () => { card.remove(); onAnswer(); } }, 'No thanks'));
  document.body.append(card);
  return card;
}
