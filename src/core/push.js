// Pushing kept changes (or a merge result) as a commit on a feature branch, then opening the pull request: one row
// under a view's header. The push itself is the local server's (tools/git_push.py): the user's own git and
// credentials, never with force, never to a stable branch. The pull request opens on the code host's own page,
// filled in, where the developer reviews and creates it: no token is needed here.

import { h } from './dom.js';
import { pickBranch } from './branch-picker.js';

/**
 * opts: {
 *   branch        where the commit goes; nameable: the developer may change it (a merge result's new branch)
 *   valid(name)   -> '' or why that name cannot take a push (stable, not a branch name)
 *   message       the commit message to start with
 *   pushed        {sha, branch, target} of an earlier push from here: shows the pull request step
 *   target        the branch the pull request goes into, to start with; branches: those to pick from
 *   push(branch, message) -> Promise<{ok, sha, branch, checkedOut} | {ok: false, message, action?: {label, run}}>
 *   prUrl(branch, target, title) -> Promise<url | null>
 *   setToken(site, token)   keeps a token for this browser session, when a push asks for one ({error: 'token'})
 *   onPushed(result, target)
 *   onClose()   done with a push: its pull request step goes
 * }
 */
export function renderPushBar(opts) {
  const root = h('div.push-bar');
  let target = opts.pushed?.target || opts.target;
  let title = opts.pushed?.title || opts.message;

  function form() {
    const message = h('input.push-message', { value: opts.message, spellcheck: 'true', placeholder: 'What the change does (the commit message)', 'aria-label': 'Commit message' });
    // a nameable branch is a new one, cut from the branch the changes were made on (which is not changed)
    const name = opts.nameable ? h('input.push-branch.mono', { value: opts.branch, spellcheck: 'false', 'aria-label': 'New branch' }) : null;
    const button = h('button.run-button.push-go');
    const why = h('span.push-error');
    const ask = h('div.push-ask');   // a token asked for: not an error, a step
    const branch = () => (name ? name.value.trim() : opts.branch);
    const paint = () => {
      const bad = opts.valid?.(branch()) || '';
      button.textContent = `Push to ${branch() || '…'}`;
      button.disabled = !!bad || !message.value.trim();
      why.textContent = bad;
    };
    message.oninput = paint;
    if (name) name.oninput = paint;
    message.onkeydown = (e) => { if (e.key === 'Enter' && !button.disabled) button.click(); };
    // a code host that takes the push only with a token: why, which permission, and where it is kept
    const tokenForm = (r) => {
      const input = h('input.push-token.mono', { type: 'password', placeholder: 'Token', autocomplete: 'off', spellcheck: 'false', 'aria-label': 'Token' });
      const use = h('button.run-button', { type: 'submit' }, 'Push with it');
      return h('form.push-token-form', {
        onsubmit: async (e) => {
          e.preventDefault();
          if (!input.value.trim()) return;
          await opts.setToken(r.site, input.value.trim());
          button.click();
        },
      },
      h('div', r.message, ' Push with ', r.need, '. ', h('span.muted', `Kept for this browser session only, sent only to ${r.site.replace(/^\w+:/, '').replace(/^https?:\/\//, '')}.`), ' ',
        r.tokenUrl ? h('a', { href: r.tokenUrl, target: '_blank', rel: 'noopener' }, 'Create one') : null),
      h('div.push-token-row', input, use));
    };
    button.onclick = async () => {
      button.disabled = true;
      button.textContent = 'Pushing…';
      why.textContent = '';
      ask.replaceChildren();
      let r;
      try { r = await opts.push(branch(), message.value.trim()); } catch (e) { r = { ok: false, message: e.message }; }
      if (!r?.ok) {
        paint();
        if (r?.error === 'token' && opts.setToken) {
          ask.replaceChildren(tokenForm(r));
          ask.querySelector('input')?.focus();
          return;
        }
        why.replaceChildren(r?.message || 'The push failed.', ...(r?.action ? [' ', h('button.link', { onclick: r.action.run }, r.action.label)] : []));
        return;
      }
      title = message.value.trim();
      opts.onPushed?.({ ...r, title }, target);
      done({ ...r, title });
    };
    root.replaceChildren(...[message, name && h('label.push-branch-field', h('span.muted', 'New branch'), name), button, why, ask].filter(Boolean));
    paint();
    if (!message.value) message.focus();
  }

  function done(r) {
    root.dataset.pushed = '1';
    const into = h('button.branch-button', { title: 'The branch the pull request goes into' }, target);
    into.onclick = async () => {
      const b = await pickBranch(into, { branches: opts.branches.filter((x) => x !== r.branch), value: target });
      if (b) { target = b; into.textContent = b; opts.onTarget?.(b); }
    };
    const create = h('button.run-button', 'Create pull request');
    const note = h('span.muted');
    create.onclick = async () => {
      const url = await opts.prUrl(r.branch, target, title).catch(() => null);
      if (url) window.open(url, '_blank', 'noopener');
      else note.textContent = 'Open the pull request on your code host: this remote is not one this knows.';
    };
    root.replaceChildren(...[
      h('span.push-done', `Pushed ${(r.sha || '').slice(0, 7)} to `, h('span.mono', r.branch)),
      r.checkedOut ? h('span.muted', { title: 'Your working copy is left as it was' }, 'git pull to have it in your working copy') : null,
      h('span.spacer'),
      h('span.muted', 'Pull request into'), into, create, note,
      opts.onClose ? h('button.icon-btn.push-close', { title: 'Done with this push', 'aria-label': 'Done with this push', onclick: opts.onClose }, '×') : null,
    ].filter(Boolean));
  }

  if (opts.pushed) done(opts.pushed); else form();
  return root;
}
