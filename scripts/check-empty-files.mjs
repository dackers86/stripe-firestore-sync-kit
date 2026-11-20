// Empty-file check (standard library only): fails when a tracked file is zero bytes. A rebase or a conflict resolution that writes a file
// before reading it leaves it empty and nothing else notices, so `npm run ci` runs this check. It looks at the working tree of the
// current checkout and prints only the file names. It cannot see lines that were lost from a file that is still not empty: that needs a
// base ref and belongs to the review routine, not to this check.
import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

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

/** The environment without the GIT_* variables (GIT_DIR, GIT_INDEX_FILE, ...) that a running git command, such as `git rebase --exec`, passes down: the check must read the repository at `root`, not another one. */
export function withoutGitEnv(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('GIT_')));
}

export function trackedFiles(root) {
  const raw = execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
    env: withoutGitEnv(),
  });
  return raw.split('\0').filter(Boolean);
}

/** -> exit code: 0 no empty tracked file, 1 at least one, 2 not a git repository. */
export function run({ root, allow = ALLOWED_EMPTY, out = console.log, err = console.error }) {
  let files;
  try {
    files = trackedFiles(root);
  } catch {
    err('check:empty-files: not a git repository or git is missing');
    return 2;
  }
  const empty = findEmptyFiles(root, files, allow);
  for (const file of empty) err(`${file} is empty`);
  out(`check:empty-files: ${String(files.length)} tracked files, ${String(empty.length)} empty`);
  return empty.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = run({ root: join(fileURLToPath(new URL('.', import.meta.url)), '..') });
}
