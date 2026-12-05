// Branch tasks asked in Ask, read here without a model: "create a branch from feature/123-qa, pull latest qa, resolve
// conflicts and push it". The viewer runs them with what it has (a new branch, the merge view, the assistant's conflict
// suggestions, the push bar); nothing is pushed until the developer has looked and clicked Push.

const FILLER = new Set(['the', 'a', 'an', 'our', 'my', 'feature', 'branch', 'latest', 'newest', 'current', 'remote', 'from',
  'in', 'into', 'changes', 'of', 'it', 'that', 'this', 'with', 'on', 'onto', 'off', 'to', 'up', 'new']);
const WORD = /^[\w.][\w./-]*$/;

const tokensOf = (text) => text.split(/[\s,;:!?()"'`]+/).map((t) => t.replace(/\.+$/, '')).filter(Boolean);

/** A word as one of the branches (exact, with or without origin/); latest: the remote's when there is one. */
function resolve(word, branches, latest) {
  const bare = word.replace(/^origin\//, '');
  if (latest && branches.includes(`origin/${bare}`)) return `origin/${bare}`;
  if (branches.includes(word)) return word;
  if (branches.includes(bare)) return bare;
  if (branches.includes(`origin/${bare}`)) return `origin/${bare}`;
  return null;
}

/** The branch named in the few words after tokens[i]: a known one first, else the first word that is not filler. */
function branchAfter(tokens, i, branches) {
  let latest = false;
  let guess = null;
  for (let j = i + 1; j < Math.min(tokens.length, i + 6); j++) {
    const t = tokens[j];
    const low = t.toLowerCase();
    if (/^(latest|newest|remote)$/.test(low)) latest = true;
    const known = resolve(t, branches, latest);
    if (known) return { name: known };
    if (/^(and|then|resolve|push|fix)$/.test(low)) break;
    if (!guess && !FILLER.has(low) && WORD.test(t)) guess = t;
  }
  return guess ? { name: guess, unknown: true } : null;
}

/**
 * text: the question; branches: every branch name the viewer knows (tips' keys).
 * -> null (not a branch task) | {from, merge?, name?, push, unknown: [words named that are no branch]}
 */
export function parseBranchTask(text, branches = []) {
  const t = String(text || '');
  if (t.length > 400) return null;   // a long question is a question, not a task
  if (!/\b(create|make|cut|start|new)\b[^.]*\bbranch\b|\bbranch\s+(off|from)\b/i.test(t)) return null;
  // "how do I create a branch from qa?", "what is new on the branch from qa": questions about branches
  if (/^\s*(how|what|which|why|where|when|who|is|are|does|do|did|should)\b/i.test(t)) return null;
  const tokens = tokensOf(t);
  const lows = tokens.map((x) => x.toLowerCase());
  const unknown = [];
  const take = (r) => { if (r?.unknown) unknown.push(r.name); return r?.name || null; };

  // from: "from X", "off (of) X", "based on X"
  let from = null;
  for (let i = 0; i < lows.length && !from; i++) {
    if (lows[i] === 'from' || lows[i] === 'off' || (lows[i] === 'on' && lows[i - 1] === 'based')) {
      // "pull latest qa from origin": that from is the merge's
      if (/^(pull|merge|latest)$/.test(lows[i - 1] || '') || /^(pull|merge)$/.test(lows[i - 2] || '')) continue;
      from = take(branchAfter(tokens, i, branches));
    }
  }
  if (!from) return null;

  // merge: "pull (latest) Y", "merge Y (into it)", "bring in Y", "sync with Y", "update (it) with/from Y", "rebase on Y"
  let merge = null;
  for (let i = 0; i < lows.length && !merge; i++) {
    const w = lows[i];
    const starts = /^(pull|merge|rebase|sync|update)$/.test(w) || (w === 'bring' && lows[i + 1] === 'in');
    if (!starts) continue;
    // "open a pull request (into qa)", "a merge request": not a branch to bring in
    if (/^(request|requests|req|pr)$/.test(lows[i + 1] || '')) continue;
    // "merge it into qa": the new branch into qa, which is a pull request, not a merge done here
    if (/^(it|that|this)$/.test(lows[i + 1] || '') && lows[i + 2] === 'into') continue;
    const r = branchAfter(tokens, i + (w === 'bring' ? 1 : 0), branches);
    // "update the README": only pull, merge and rebase name a branch the viewer does not know
    if (r?.unknown && !/^(pull|merge|rebase)$/.test(w)) continue;
    if (r && r.name !== from) merge = take(r);
  }

  // the new branch's name: "named Z", "called Z", "name it Z", "branch Z from", "push (it) to/as Z"
  let name = null;
  const named = /\b(?:named|called|name it|call it)\s+([\w.][\w./-]*)/i.exec(t)
    || /\bbranch\s+(?!from\b|off\b|named\b|called\b)([\w.][\w./-]*\/[\w./-]+|[\w.-]+-[\w./-]+)\s+(?:from|off)\b/i.exec(t)
    || /\bpush\s+(?:it\s+|that\s+|this\s+)?(?:to|as)\s+(?!(?:it|that|the|a|new|branch|origin|upstream|remote|github|gitlab|bitbucket|azure|server)\b)([\w.][\w./-]*)/i.exec(t);
  if (named) name = named[1].replace(/\.+$/, '');
  // an existing branch is not a new one's name: the card says it named another
  let taken = null;
  if (name && resolve(name, branches)) { taken = name; name = null; }

  return { from, merge, name, push: /\bpush\b/i.test(t), unknown, ...(taken ? { taken } : {}) };
}

/** A name for the new branch when none was asked: from's own name with what came in, e.g. feature/123-qa-with-qa. */
export function taskBranchName(task) {
  const bare = (b) => b.replace(/^origin\//, '');
  if (task.name) return task.name;
  if (!task.merge) return `${bare(task.from)}-copy`;
  return `${bare(task.from)}-with-${bare(task.merge).replace(/^(feature|bugfix|hotfix)\//, '')}`;
}

/** What the task will do, in a line. */
export function describeTask(task, name = taskBranchName(task)) {
  const bare = (b) => b.replace(/^origin\//, '');
  const steps = [`New branch ${name} from ${bare(task.from)}`];
  if (task.merge) steps.push(`merge ${task.merge}`, 'suggest a fix for each conflict');
  steps.push('you review, then push');
  return steps.join(' → ');
}

/**
 * While typing: whether the words run as a branch task ({task}), or read like one that will not ({example}: the same
 * request in words that do), or neither (null).
 */
export function branchTaskHint(text, branches = []) {
  const t = String(text || '').trim();
  if (!t || t.length > 400) return null;
  const task = parseBranchTask(t, branches);
  if (task) return { task };
  const named = [];
  for (const w of tokensOf(t)) { const b = resolve(w, branches); if (b && !named.includes(b)) named.push(b); }
  const verb = /\b(merge|pull|rebase|sync|bring in)\b/i.test(t);
  if (!(verb && named.length) && !/\b(create|make|cut|new)\b[^.]*\bbranch\b/i.test(t)) return null;
  // "merge qa into feature/x": a new branch from feature/x, with qa merged
  const into = /\binto\s+([\w.][\w./-]*)/i.exec(t);
  let from = into && resolve(into[1], branches);
  let merge = named.find((b) => b !== from) || null;
  if (!from) { from = named.find((b) => b !== merge && named.indexOf(b) > 0) || null; if (!from && named.length === 1 && !verb) { from = named[0]; merge = null; } }
  const bare = (b) => b.replace(/^origin\//, '');
  const example = [`create a branch from ${from ? bare(from) : '<branch>'}`, verb ? `pull ${merge ? bare(merge) : '<branch>'}` : null,
    /\bpush\b/i.test(t) || verb ? 'resolve conflicts and push it' : null].filter(Boolean).join(', ');
  return { example, ready: !!from && (!verb || !!merge) };
}
