// Fails on main when the newest commit has a co-author line, which GitHub can add to a squash merge (standard library only). Only that
// commit is read, so a shallow checkout is enough. A workflow run says which branch it is for (a pull request run is not for main);
// elsewhere the checked-out branch does. Every other branch is left alone: its commits are checked before the merge.
//
// Usage: node scripts/check-main-commit.mjs
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';
import { TRAILER } from './merge-helper.mjs';

export function run({ root, env = process.env }) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: withoutGitEnv(env),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  try {
    const ref = env.GITHUB_ACTIONS
      ? env.GITHUB_REF
      : `refs/heads/${git('rev-parse', '--abbrev-ref', 'HEAD').trim()}`;
    if (ref !== 'refs/heads/main') {
      console.log('main commit: skipped, this is not main');
      return 0;
    }
    if (!TRAILER.test(git('log', '-1', '--format=%B'))) {
      console.log('main commit: ok');
      return 0;
    }
    console.error('main commit: the newest commit on main has a co-author line');
    return 1;
  } catch (error) {
    console.error(`main commit: not checked: ${error.message}`);
    return 2;
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = run({ root: resolve(dirname(fileURLToPath(import.meta.url)), '..') });
}
