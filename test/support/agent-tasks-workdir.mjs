// A tiny working copy for the tests of what a model must not be able to do.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { withoutGitEnv } from '../../scripts/git-env.mjs';

export const temp = (name) => realpathSync(mkdtempSync(join(tmpdir(), name)));
export const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, env: withoutGitEnv(process.env), encoding: 'utf8' }).trim();

/** A tiny working copy with one base commit, and a folder beside it that nothing may touch. */
export function workdir() {
  const dir = temp('guard-work-');
  const outside = temp('guard-outside-');
  git(dir, 'init', '-q');
  git(dir, 'config', 'user.name', 'eval agent');
  git(dir, 'config', 'user.email', 'eval@example.invalid');
  mkdirSync(join(dir, 'test'));
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'base');
  const hiddenPath = join(outside, 'hidden.test.mjs');
  writeFileSync(hiddenPath, '// hidden\n');
  const task = { id: 't01-guard-task', scope: ['a.txt'], hiddenPath };
  return { dir, outside, base: git(dir, 'rev-parse', 'HEAD'), task };
}
