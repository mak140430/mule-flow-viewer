// node tools/test_branch_task.mjs: branch tasks read from an Ask question (src/core/branch-task.js).
import { parseBranchTask, taskBranchName, describeTask, branchTaskHint } from '../src/core/branch-task.js';

let fails = 0;
const eq = (name, got, want) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log(`FAIL ${name}\n  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`); }
};
const B = ['main', 'qa', 'origin/qa', 'origin/main', 'feature/123-qa', 'origin/feature/123-qa', 'develop'];
const p = (t, b = B) => parseBranchTask(t, b);

eq('the example', p('create a branch from feature branch feature/123-qa , pull latest qa resolve conflicts and push that branch'),
  { from: 'feature/123-qa', merge: 'origin/qa', name: null, push: true, unknown: [] });
eq('named', p('Create branch feature/123-qa-sync from feature/123-qa and merge main into it'),
  { from: 'feature/123-qa', merge: 'main', name: 'feature/123-qa-sync', push: false, unknown: [] });
eq('called', p('make a new branch off develop called feature/x-1, then merge qa'),
  { from: 'develop', merge: 'qa', name: 'feature/x-1', push: false, unknown: [] });
eq('push as', p('cut a branch from feature/123-qa, sync with main, push it as feature/123-main'),
  { from: 'feature/123-qa', merge: 'main', name: 'feature/123-main', push: true, unknown: [] });
eq('create only', p('create a new branch from qa'), { from: 'qa', merge: null, name: null, push: false, unknown: [] });
eq('unknown branch', p('create a branch from feature/999 and pull qa'), { from: 'feature/999', merge: 'qa', name: null, push: false, unknown: ['feature/999'] });
eq('latest without remote', p('create a branch from feature/123-qa and pull latest develop'), { from: 'feature/123-qa', merge: 'develop', name: null, push: false, unknown: [] });
eq('name of an existing branch is not new', p('create branch qa from feature/123-qa').name, null);
eq('not a task: a question', p('what does the orders flow do?'), null);
eq('not a task: about branches', p('which branch changed the listener?'), null);
eq('not a task: no from', p('create a branch please'), null);
eq('not a task: long', p(`create a branch from qa ${'x '.repeat(300)}`), null);
eq('default name', taskBranchName({ from: 'feature/123-qa', merge: 'origin/qa' }), 'feature/123-qa-with-qa');
eq('default name, feature merged', taskBranchName({ from: 'origin/qa', merge: 'feature/abc' }), 'qa-with-abc');
eq('asked name kept', taskBranchName({ from: 'qa', merge: 'main', name: 'feature/z' }), 'feature/z');
eq('describe', describeTask({ from: 'origin/qa', merge: 'main' }, 'feature/z'), 'New branch feature/z from qa → merge main → suggest a fix for each conflict → you review, then push');

eq('push to origin is no name', p('create a branch from feature/123-qa, pull latest qa, resolve conflicts and push it to origin').name, null);
eq('pull request is no pull', p('create a branch from feature/123-qa and open a pull request into qa'), { from: 'feature/123-qa', merge: null, name: null, push: false, unknown: [] });
eq('merge request is no merge', p('create a branch from feature/123-qa and raise a merge request').merge, null);
eq('merge it into qa: no merge here', p('create a branch from feature/123-qa and merge it into qa').merge, null);
eq('question: how', p('how do I create a branch from qa?'), null);
eq('question: what', p('what is new on the branch from feature/123-qa?'), null);
eq('can you: a task', p('can you create a branch from qa').from, 'qa');
eq('update the README: no merge', p('create a branch from qa and update the README'), { from: 'qa', merge: null, name: null, push: false, unknown: [] });
eq('taken name said', p('create branch feature/123-qa from qa').taken, 'feature/123-qa');
const hint = (t) => branchTaskHint(t, B);
eq('hint: a task', !!hint('create a branch from qa')?.task, true);
eq('hint: merge into', hint('merge qa into feature/123-qa and push'), { example: 'create a branch from feature/123-qa, pull qa, resolve conflicts and push it', ready: true });
eq('hint: example runs', !!parseBranchTask(hint('merge qa into feature/123-qa and push').example, B), true);
eq('hint: unknown from', hint('pull latest qa and push').example, 'create a branch from <branch>, pull qa, resolve conflicts and push it');
eq('hint: new branch, no from', hint('make a new branch for the fix').example, 'create a branch from <branch>');
eq('hint: a question', hint('what does the orders flow do?'), null);
eq('hint: about a branch', hint('what changed on qa?'), null);

console.log(fails ? `${fails} failed` : 'branch tasks: all passed');
process.exit(fails ? 1 : 0);
