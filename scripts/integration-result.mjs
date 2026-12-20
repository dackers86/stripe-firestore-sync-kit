// The result of an integration run as a small JSON file that the weekly workflow keeps as a build artefact. The repository is public, so the file
// holds only test file names, test names, pass or fail, counts, the commit and the date: no message, no console line, no environment value.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const RESULT_PATH = join('reports', 'integration-result.json');

/** Something shaped like a key, a signing secret, a Stripe object id, a client secret or an email address. */
const PRIVATE =
  /(?:sk|rk|whsec)_|_secret_|[A-Za-z]{2,}_(?=[A-Za-z0-9]*[A-Z0-9])[A-Za-z0-9]{8,}|[^\s@]+@[^\s@]+\.[A-Za-z]{2,}/;

/** The name of a test or file, or a fixed word when it could carry one of those. */
export function safeName(name) {
  return PRIVATE.test(name) ? '[name not shown]' : name;
}

/**
 * Writes the final file from what the reporter left in it. `exitCode` is that of the whole run, which also fails when the clean-up after the last
 * file does. A run that ended before the reporter wrote anything is recorded as failed with no files.
 */
export function finishResult(path, { exitCode, commit, date }) {
  let seen;
  try {
    seen = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    seen = undefined;
  }
  const result = {
    result: exitCode === 0 && seen?.passed === true ? 'passed' : 'failed',
    commit: /^[0-9a-f]{40}$/.test(commit ?? '') ? commit : 'unknown',
    date,
    counts: seen?.counts ?? null,
    files: seen?.files ?? [],
  };
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(result, null, 2)}\n`);
}

/** Removes the file of an earlier run, so that it can never be taken for the result of this one. */
export function removeResult(path) {
  rmSync(path, { force: true });
}
