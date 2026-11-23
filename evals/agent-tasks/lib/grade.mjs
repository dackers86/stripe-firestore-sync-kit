// Grades one finished run in its working copy: the agent's changes are committed, then four checks run. Nothing here asks the agent anything.
//   hidden    the hidden test of the task passes (it is copied in now, and removed again)
//   suite     the whole test suite passes
//   standards the agent's commit passes the repository's own commit check, and the repository check is clean
//   scope     every file the agent changed is one the task allows (a name ending in / allows a folder); a run that changed nothing is in scope
import { execFile } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { withoutGitEnv } from '../../../scripts/git-env.mjs';

export function withinScope(files, scope) {
  return files.every((file) =>
    scope.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry)),
  );
}

function defaultExec(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { ...options, maxBuffer: 20_000_000 }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        output: `${stdout}${stderr}`,
      });
    });
  });
}

/** Commits what the agent changed (nothing to commit is fine), runs the four checks and answers { hidden, suite, standards, scope, files, committed }. */
export async function grade({ task, dir, base, commitMessage, exec = defaultExec }) {
  const env = {
    ...withoutGitEnv(process.env),
    PATH: process.env['PATH'] ?? '',
    HOME: dir,
    CI: '1',
    NODE_ENV: 'test',
  };
  const run = (file, args) => exec(file, args, { cwd: dir, env });
  const git = (...args) => run('git', args);
  const vitest = (...files) => run(join(dir, 'node_modules', '.bin', 'vitest'), ['run', ...files]);

  await git('add', '-A');
  const pending = await git('status', '--porcelain');
  const committed = pending.output.trim() !== '';
  if (committed)
    await git(
      'commit',
      '-q',
      '--no-verify',
      '-m',
      commitMessage.trim() === '' ? 'update' : commitMessage,
    );
  const changed = await git('diff', '--name-only', `${base}..HEAD`);
  const files = changed.output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const hiddenCopy = join(dir, 'test', `hidden-${task.id}.test.mjs`);
  mkdirSync(join(dir, 'test'), { recursive: true });
  copyFileSync(task.hiddenPath, hiddenCopy);
  const hidden = (await vitest(`test/hidden-${task.id}.test.mjs`)).code === 0;
  await rm(hiddenCopy, { force: true });
  const suite = (await vitest()).code === 0;

  let standards = false;
  if (committed) {
    const commits = await run(process.execPath, [
      'scripts/standards-check.mjs',
      'commits',
      `${base}..HEAD`,
    ]);
    const hygiene = await run(process.execPath, ['scripts/standards-check.mjs', 'hygiene', '.']);
    standards = commits.code === 0 && hygiene.code === 0;
  }
  return { hidden, suite, standards, scope: withinScope(files, task.scope), files, committed };
}
