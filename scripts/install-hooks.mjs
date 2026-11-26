// Installs the pre-push guard for main (standard library only) into the hooks folder git uses for this clone. An existing pre-push hook is kept as
// `pre-push.previous` and still runs after the guard. Other hooks are not touched.
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

const MARKER = 'kit-main-guard';
const SOURCE = new URL('./hooks/pre-push', import.meta.url);

export function installHooks({ root = process.cwd() } = {}) {
  const hooks = resolve(
    root,
    execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: root,
      encoding: 'utf8',
      env: withoutGitEnv(),
    }).trim(),
  );
  mkdirSync(hooks, { recursive: true });
  const target = join(hooks, 'pre-push');
  const previous = join(hooks, 'pre-push.previous');
  if (existsSync(target) && !readFileSync(target, 'utf8').includes(MARKER)) {
    if (existsSync(previous))
      throw new Error(
        `${target} is another hook and pre-push.previous exists already: combine them by hand, then run this again`,
      );
    renameSync(target, previous);
    chmodSync(previous, 0o755);
  }
  writeFileSync(target, readFileSync(SOURCE));
  chmodSync(target, 0o755);
  return { hooks, keptPrevious: existsSync(previous) };
}

if (isMain(import.meta.url)) {
  const { hooks, keptPrevious } = installHooks();
  console.log(
    `installed the pre-push guard for main in ${hooks}${keptPrevious ? ' (the earlier pre-push hook still runs after it)' : ''}`,
  );
}
