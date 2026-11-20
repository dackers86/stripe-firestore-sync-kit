import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { withoutGitEnv } from '../../scripts/check-empty-files.mjs';

export const repoScripts = resolve(import.meta.dirname, '..', '..', 'scripts');
const made = [];

/** Removes every directory that `twoPaths` made. Call it from `afterAll`. */
export function cleanUp() {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
}

/** A throwaway git repository that holds a copy of the scripts, and a symbolic link to it: the same repository reached by two paths. */
export function twoPaths(files = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'guard-')));
  made.push(base);
  const real = join(base, 'real');
  mkdirSync(real);
  cpSync(repoScripts, join(real, 'scripts'), { recursive: true });
  symlinkSync(join(repoScripts, '..', 'node_modules'), join(real, 'node_modules')); // the scripts import packages such as yaml
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(real, name, '..'), { recursive: true });
    writeFileSync(join(real, name), content);
  }
  execFileSync('git', ['init', '-q'], { cwd: real, env: withoutGitEnv() });
  execFileSync('git', ['add', '-A'], { cwd: real, env: withoutGitEnv() });
  const link = join(base, 'link');
  symlinkSync(real, link);
  return { real, link };
}

/** Runs a script of the copy at `cwd` and returns its exit code and output. */
export const run = (cwd, script, args = []) => {
  const r = spawnSync(process.execPath, [join(cwd, 'scripts', script), ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 120_000,
    env: withoutGitEnv(),
  });
  return { code: r.status, out: r.stdout, err: r.stderr };
};
