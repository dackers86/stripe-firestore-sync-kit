// Empty-file check (standard library only): fails when a tracked file is zero bytes. A rebase or a conflict resolution that writes a file
// before reading it leaves it empty and nothing else notices, so `npm run ci` runs this check. It looks at the working tree of the
// current checkout and prints only the file names. It cannot see lines that were lost from a file that is still not empty: that needs a
// base ref and belongs to the review routine, not to this check.
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

export { withoutGitEnv };

/** Tracked files that are meant to be empty, by repository path. None are expected: add one here, with the reason, only when a file must be empty. */
export const ALLOWED_EMPTY = [];

/** -> [path] of tracked regular files of zero bytes that are not on the allowlist. A file that is missing from the working tree is skipped. */
export function findEmptyFiles(root, files, allow = ALLOWED_EMPTY) {
  const allowed = new Set(allow);
  const empty = [];
  for (const file of files) {
    let stat;
    try {
      stat = lstatSync(join(root, file));
    } catch {
      continue;
    }
    if (stat.isFile() && stat.size === 0 && !allowed.has(file)) empty.push(file);
  }
  return empty;
}

export function trackedFiles(root) {
  const raw = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    env: withoutGitEnv(),
  });
  return raw.split('\0').filter(Boolean);
}

/** -> exit code: 0 no empty tracked file, 1 at least one or no tracked file at all (a check of nothing must not pass), 2 not a git repository. */
export function run({ root, allow = ALLOWED_EMPTY, out = console.log, err = console.error }) {
  let files;
  try {
    files = trackedFiles(root);
  } catch {
    err('check:empty-files: not a git repository or git is missing');
    return 2;
  }
  if (files.length === 0) {
    err('check:empty-files: 0 tracked files: nothing was checked');
    return 1;
  }
  const empty = findEmptyFiles(root, files, allow);
  for (const file of empty) err(`${file} is empty`);
  out(`check:empty-files: ${String(files.length)} tracked files, ${String(empty.length)} empty`);
  return empty.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = run({ root: join(fileURLToPath(new URL('.', import.meta.url)), '..') });
}
