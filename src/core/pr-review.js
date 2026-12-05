// A pull request reviewed by Claude Code or Codex: comments tied to the elements it adds or changes (a step, a flow,
// a global element, or a line of another file), shown on the canvas, each posted to the pull request only when its
// Post is clicked. The model sees the diff of each changed file and the list of changed elements with their ids.

import { walkFlow } from './model.js';
import { unifiedDiff } from './edits.js';

const SEVERITIES = ['issue', 'suggestion', 'question'];
const DIFF_BUDGET = 160_000;

/** The elements a comparison adds or changes, on its new side: [{id, file, line, label, key, diff, reasons, flow}]. */
export function changedElements(d) {
  const out = [];
  const add = (item, flow) => {
    if (!item.node?.line) return;
    out.push({ id: item.id, file: item.file, line: item.node.line, label: item.name && item.kind !== 'processor' ? item.name : item.label, key: item.key, diff: item.diff, reasons: item.reasons || [], flow: flow?.name || null });
  };
  for (const c of d.configs.values()) {
    for (const g of c.globals || []) if (g.diff === 'added' || g.diff === 'changed') add(g, null);
    for (const f of c.flows) {
      if (f.diff === 'added') { add(f, f); continue; }
      walkFlow(f, (p) => { if (p.diff === 'added' || p.diff === 'changed') add(p, f); });
    }
  }
  return out;
}

/** What is sent: the instructions with the changed elements in `text`, each changed file's diff in `files`. */
export function reviewRequest(d, { title }) {
  const elements = changedElements(d);
  const files = [];
  let used = 0;
  for (const f of d.files) {
    if (f.status === 'removed') continue;
    const patch = unifiedDiff(f.path, d.base.texts.get(f.path) ?? null, d.head.texts.get(f.path) ?? null);
    if (used + patch.length > DIFF_BUDGET) { files.push({ path: `${f.path}.diff`, text: '(too large to send: not reviewed)' }); continue; }
    used += patch.length;
    files.push({ path: `${f.path}.diff`, text: patch });
  }
  const list = elements.map((e) => `- [${e.id}] ${e.file}:${e.line} ${e.key} "${e.label}" ${e.diff}${e.reasons.length ? ` (${e.reasons.join(', ')})` : ''}${e.flow ? ` in flow ${e.flow}` : ''}`).join('\n');
  const text = `Review this MuleSoft (Mule 4) pull request, ${title}, as a senior Mule developer would before approving it. The attached files are the diff of each changed file.

Comment only on what this pull request adds or changes, and only where it matters: bugs, wrong error handling, a missing or wrong config-ref or flow-ref, DataWeave mistakes, secrets or hosts written in the XML, performance or reliability problems, missing tests. No praise, no summary, no comment on formatting. Fewer, better comments.

Changed elements (id, file:line of the new version, kind, label, how it changed):
${list || '(none: only other files changed)'}

Reply with ONLY a JSON array, no code fence, no other text. Each item: {"id": "<an id from the list, or empty>", "file": "<path>", "line": <line in the new version>, "severity": "issue" | "suggestion" | "question", "comment": "<what is wrong and what to do, in one to three sentences>"}. Use an element's id when the comment is about it. Reply [] when nothing needs a comment.`;
  return { text, files, elements };
}

/** The first JSON array in a reply (a code fence or words around it are dropped). */
function arrayIn(text) {
  const s = text.replace(/```(?:json)?/g, '');
  const start = s.indexOf('[');
  for (let end = s.lastIndexOf(']'); start >= 0 && end > start; end = s.lastIndexOf(']', end - 1)) {
    try { const v = JSON.parse(s.slice(start, end + 1)); if (Array.isArray(v)) return v; } catch { /* a shorter one */ }
  }
  return null;
}

/**
 * The comments in a reply, each tied to a changed element when it names one (its file and line then), else to a file
 * and line the comparison changed. -> {comments: [{id, file, line, severity, comment, label}], error?}
 */
export function parseReview(text, elements, d) {
  const items = arrayIn(text || '');
  if (!items) return { comments: [], error: 'The answer was not a list of comments.' };
  const byId = new Map(elements.map((e) => [e.id, e]));
  const files = new Set(d.files.filter((f) => f.status !== 'removed').map((f) => f.path));
  const comments = [];
  for (const it of items) {
    const comment = typeof it?.comment === 'string' ? it.comment.trim() : '';
    if (!comment) continue;
    const severity = SEVERITIES.includes(it.severity) ? it.severity : 'suggestion';
    const el = byId.get(String(it.id || ''));
    if (el) { comments.push({ id: el.id, file: el.file, line: el.line, severity, comment, label: el.label }); continue; }
    const file = typeof it.file === 'string' ? it.file.replace(/^\/+/, '') : '';
    const line = Number.isInteger(it.line) && it.line > 0 ? it.line : null;
    if (!files.has(file)) continue;
    // a line of a changed element: tied to it
    const near = elements.find((e) => e.file === file && e.line === line);
    comments.push({ id: near?.id || null, file, line, severity, comment, label: near?.label || file.split('/').pop() });
  }
  return { comments };
}

/** The text posted for a comment. */
export const postBody = (c) => `${c.severity === 'issue' ? '**Issue:** ' : c.severity === 'question' ? '**Question:** ' : ''}${c.comment}`;
