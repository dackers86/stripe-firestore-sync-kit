// One line of JSON for one evaluation run, for a file outside the repository: counts for each task and arm, the task ids, the codes of the rules that
// a commit broke, and the facts of the run. It never holds what a model said, a commit message, a file name or the text of a violation: the codes are
// the names of rules and nothing else, and a line with a long text in it is refused.
import { appendFileSync, existsSync, lstatSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarise } from './report.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..', '..');
const CODE = /^[a-z][a-z0-9_-]{1,60}$/;
const FULL_SHA = /^[0-9a-f]{40}$/;
const MAX_TEXT = 200;

/** The rule names of `commits: [rule] ...` style lines, once each, in order. Nothing else of the lines is kept. */
export function reasonCodes(lines) {
  const found = [];
  for (const line of Array.isArray(lines) ? lines : []) {
    const code = /\[([^\]]{1,80})\]/.exec(String(line ?? ''))?.[1];
    if (code !== undefined && CODE.test(code) && !found.includes(code)) found.push(code);
  }
  return found;
}

const bad = (why) => {
  throw new Error(`results line: ${why}`);
};

/** The line for one run. `results` are the rows of the run; the other fields are facts about it. */
export function resultsLine({
  results,
  model,
  modelDigest,
  harnessSha,
  guidanceSha,
  temperature,
  repeats,
  date,
}) {
  if (typeof model !== 'string' || !/^[A-Za-z0-9._:/-]{1,80}$/.test(model)) bad('not a model name');
  if (typeof modelDigest !== 'string' || !/^[A-Za-z0-9]{1,64}$/.test(modelDigest))
    bad('not a digest');
  if (typeof harnessSha !== 'string' || !FULL_SHA.test(harnessSha))
    bad('the harness commit must be a full hash');
  if (guidanceSha !== null && !(typeof guidanceSha === 'string' && FULL_SHA.test(guidanceSha)))
    bad('the guidance commit must be a full hash or null');
  if (typeof temperature !== 'number' || !(temperature >= 0 && temperature <= 2))
    bad('the temperature is out of range');
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 5) bad('the repeats are out of range');
  if (
    typeof date !== 'string' ||
    Number.isNaN(Date.parse(date)) ||
    !/^\d{4}-\d{2}-\d{2}T/.test(date)
  )
    bad('the date is not a date');
  const arms = {};
  const summary = summarise(results);
  for (const [arm, tasks] of Object.entries(summary)) {
    arms[arm] = {};
    for (const [task, cell] of Object.entries(tasks)) {
      const codes = [];
      for (const r of results) {
        if (r.arm === arm && r.task === task)
          for (const c of reasonCodes(r.standardsReasons)) if (!codes.includes(c)) codes.push(c);
      }
      arms[arm][task] = {
        runs: cell.runs,
        hidden: cell.hidden,
        suite: cell.suite,
        standards: cell.standards,
        scope: cell.scope,
        finished: cell.finished,
        reasons: codes,
      };
    }
  }
  const tasks = [...new Set(results.map((r) => r.task))].sort();
  return {
    schemaVersion: 1,
    date,
    model,
    modelDigest,
    harnessSha,
    guidanceSha,
    temperature,
    repeats,
    tasks,
    arms,
  };
}

/** The real path of a file or of a file that does not exist yet: the links of its nearest existing folder are followed, the rest is kept as it is. */
function realPath(path) {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(realPath(parent), basename(full));
  }
}

/** Throws unless `path` is a file name outside the repository. Links are followed before the check. */
export function assertOutsideRepository(path, { repo = repoRoot } = {}) {
  if (typeof path !== 'string' || path === '') throw new Error('results line: a path is needed');
  const file = realPath(path);
  const root = realpathSync(resolve(repo));
  if (file === root || file.startsWith(root + sep))
    throw new Error('results line: the file must be outside the repository');
  // a link whose target does not exist cannot be followed above, and the line would create the target, wherever it is
  if (lstatSync(resolve(path), { throwIfNoEntry: false })?.isSymbolicLink() && !existsSync(path))
    throw new Error('results line: the file must not be a link that leads to nothing');
}

/** Appends the line to a file that must be outside the repository, so a run can never be committed by accident. Links are followed before the check. */
export function appendResultsLine(path, line, { repo = repoRoot } = {}) {
  assertOutsideRepository(path, { repo });
  const file = realPath(path);
  const text = JSON.stringify(line);
  for (const piece of text.match(/"[^"]*"/g) ?? [])
    if (piece.length > MAX_TEXT) throw new Error('results line: a text in the line is too long');
  appendFileSync(file, `${text}\n`);
}
