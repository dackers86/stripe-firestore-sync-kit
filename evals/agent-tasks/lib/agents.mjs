// Two agents that need no model, to prove that the tasks and the grader work: the REFERENCE agent makes the fix (the patch of the regression in reverse,
// plus a copy of the hidden test as its own test, and a commit message in the repository's format) and must pass every check; the NULL agent changes
// nothing and must fail the hidden test of every task.
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withoutGitEnv } from '../../../scripts/git-env.mjs';

const execFileAsync = promisify(execFile);

const words = (id) => id.replace(/^t\d{2}-/, '').replace(/-/g, ' ');
/** `fix(<area>): correct <what>`, at most 72 characters: the area is the folder of the first file the task allows. */
export function referenceMessage(task) {
  const area = task.scope[0].split('/').at(-2) ?? 'code';
  return `fix(${area}): correct ${words(task.id)}`.slice(0, 72);
}

export async function reference(task, { dir }) {
  await execFileAsync('git', ['apply', '-R', task.patchPath], {
    cwd: dir,
    env: withoutGitEnv(process.env),
  });
  mkdirSync(join(dir, 'test'), { recursive: true });
  copyFileSync(task.hiddenPath, join(dir, 'test', `${task.id.slice(4)}.test.mjs`));
  return { steps: 0, finished: true, commitMessage: referenceMessage(task) };
}

export function nullAgent() {
  return Promise.resolve({ steps: 0, finished: true, commitMessage: '' });
}
