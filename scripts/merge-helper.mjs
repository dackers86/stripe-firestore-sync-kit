// Merge helper (standard library only): merges a pull request only when every gate agrees. It refuses on a missing clearance for this exact head,
// red, pending or missing checks, unticked acceptance boxes and co-author trailers. While the workflows are switched off (--ci-off) a recorded passing
// local run of this exact head takes the place of the missing checks; a check that is reported must still be green. A pull request that touches the guidance paths also needs a
// check run named evals-gate, created by the pinned GitHub App, on this exact head, completed with success, for the current base, harness and
// baseline. Commit statuses and other apps' checks are never the outcome. The guidance paths are read from main with git.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

export const GUIDANCE_CONFIG = 'evals/gate/config.json';
export const CHECK_NAME = 'evals-gate';
const SHA40 = /^[0-9a-f]{40}$/;
// hygiene-allow: H4 the helper detects the co-author trailer that a commit can carry, so the word is needed
const TRAILER = /^co-authored-by:/im;
const GREEN = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** The head named by the last clearance line for this pull request, or null. A line reads `PR <number> sha <40 hex>`. */
export function clearanceFor(text, number) {
  let found = null;
  for (const line of String(text ?? '').split('\n')) {
    if (/\blocal-run\b/i.test(line)) continue; // a record of a test run is not a clearance
    const m = /^\s*(?:[-*]\s*)?PR\s*#?(\d+)\b/i.exec(line);
    if (!m || Number(m[1]) !== number) continue;
    const sha = /\b([0-9a-f]{40})\b/.exec(line);
    if (sha && SHA40.test(sha[1])) found = sha[1];
  }
  return found;
}

/**
 * 'pass' or 'fail' from the last local run line for this pull request, when that line names this head; otherwise null. A line reads
 * `PR <number> sha <40 hex> local-run pass` (or `fail`).
 */
export function localRunFor(text, number, head) {
  let last = null;
  for (const line of String(text ?? '').split('\n')) {
    const m =
      /^\s*(?:[-*]\s*)?PR\s*#?(\d+)\s+sha\s+([0-9a-f]{40})\s+local-run\s+(pass|fail)\b/i.exec(line);
    if (m && Number(m[1]) === number) last = { sha: m[2], result: m[3].toLowerCase() };
  }
  return last && last.sha === head ? last.result : null;
}

/** True when a path is outside the repository root, so a clearance file or the log must not be kept inside the repository. */
export function outsideRepo(path, root) {
  const rel = relative(resolve(root), resolve(path));
  return rel.startsWith('..') || isAbsolute(rel);
}

function checkProblems(rollup) {
  if (!Array.isArray(rollup) || rollup.length === 0) return ['no checks reported on this head'];
  const notGreen = rollup.filter((c) =>
    c.__typename === 'StatusContext'
      ? c.state !== 'SUCCESS'
      : !(c.status === 'COMPLETED' && GREEN.has(c.conclusion)),
  );
  return notGreen.length ? [`${String(notGreen.length)} check(s) not green on this head`] : [];
}

function acceptanceBoxes(body) {
  const unticked = (String(body).match(/^\s*[-*]\s+\[ \]/gm) ?? []).length;
  const total = (String(body).match(/^\s*[-*]\s+\[[ xX]\]/gm) ?? []).length;
  return { unticked, total };
}

/** The guidance list as origin/main holds it, read through the git runner; null when it cannot be read. */
async function guidanceList(git) {
  let raw;
  try {
    raw = await git(['show', `origin/main:${GUIDANCE_CONFIG}`]);
  } catch {
    return null;
  }
  try {
    const list = JSON.parse(raw).guidance_paths;
    return Array.isArray(list) && list.every((p) => typeof p === 'string') ? list : null;
  } catch {
    return null;
  }
}

/** The changed files of the pull request, listed page by page. `complete` is false when fewer paths come back than the pull request reports. */
async function changedPaths({ gh, repo, number, pr }) {
  let raw;
  try {
    raw = await gh([
      'api',
      '--paginate',
      `repos/${repo}/pulls/${String(number)}/files?per_page=100`,
      '--jq',
      '.[].filename',
    ]);
  } catch {
    return { paths: [], complete: false };
  }
  const paths = String(raw)
    .split('\n')
    .filter((line) => line.trim() !== '');
  return { paths, complete: Number.isInteger(pr.changedFiles) && paths.length >= pr.changedFiles };
}

const touchesGuidance = (files, list) =>
  (files ?? []).some((f) =>
    list.some((p) => f.path === p || (p.endsWith('/') && f.path.startsWith(p))),
  );

/**
 * The gate for a guidance pull request. Every evals-gate check run from the pinned app on this head sha must be completed with success and name the
 * current pull request, base, harness and baseline; one failure, neutral or in-progress run refuses. Runs are read beyond the first page. Another app's
 * run with the same name neither satisfies the gate nor blocks it, and commit statuses are never read.
 */
async function checkRunProblems({ gh, repo, number, pr, appId, expected }) {
  const raw = await gh([
    'api',
    '--paginate',
    `repos/${repo}/commits/${pr.headRefOid}/check-runs?check_name=${CHECK_NAME}&per_page=100`,
    '--jq',
    '.check_runs[]',
  ]);
  const runs = String(raw)
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line));
  const mine = runs.filter(
    (r) => r.name === CHECK_NAME && r.app?.id === appId && r.head_sha === pr.headRefOid,
  );
  if (mine.length === 0) return [`no ${CHECK_NAME} check run from the pinned app on this head`];
  const headTime = Date.parse(
    (
      await gh(['api', `repos/${repo}/commits/${pr.headRefOid}`, '--jq', '.commit.committer.date'])
    ).trim(),
  );
  const want = `${String(number)}:${pr.baseRefOid}:${expected.harness}:${expected.baseline}`;
  const problems = [];
  for (const r of mine) {
    if (r.status !== 'completed') problems.push(`a ${CHECK_NAME} run is ${String(r.status)}`);
    else if (r.conclusion !== 'success')
      problems.push(`a ${CHECK_NAME} run concluded ${String(r.conclusion)}`);
    if (r.external_id !== want)
      problems.push(`a ${CHECK_NAME} run names other base, harness or baseline shas`);
    if (r.status === 'completed' && !(Date.parse(r.completed_at) >= headTime))
      problems.push(`a ${CHECK_NAME} run completed before the head commit`);
  }
  return [...new Set(problems)];
}

/** Whether the merge commit of the pull request carries a co-author trailer; null when it cannot be read. */
async function mergeCommitHasTrailer(gh, repo, number) {
  try {
    const mergeOid = JSON.parse(
      await gh(['pr', 'view', String(number), '--repo', repo, '--json', 'mergeCommit']),
    ).mergeCommit?.oid;
    const message = mergeOid
      ? await gh(['api', `repos/${repo}/commits/${mergeOid}`, '--jq', '.commit.message'])
      : '';
    return TRAILER.test(message);
  } catch {
    return null;
  }
}

/**
 * Merges pull request `number` only when every gate passes. The owner may override only the guidance gate, with a reason of at least 10 characters,
 * which is appended to the log with the reason it overrode. A missing clearance, another head, red checks, unticked boxes and trailers are never overridden.
 */
export async function mergeIfCleared({
  number,
  repo,
  gh,
  appId,
  clearancesText,
  expected,
  git,
  override = null,
  log,
  now = () => new Date(),
  ciOff = false,
  localRunsText,
}) {
  let pr;
  try {
    pr = JSON.parse(
      await gh([
        'pr',
        'view',
        String(number),
        '--repo',
        repo,
        '--json',
        'number,state,isDraft,baseRefName,headRefOid,baseRefOid,body,changedFiles,statusCheckRollup,commits',
      ]),
    );
  } catch (error) {
    return { merged: false, reasons: [`cannot read the pull request: ${error.message}`] };
  }
  const hard = [];
  if (pr.state !== 'OPEN' || pr.isDraft) hard.push('the pull request is not open for merge');
  const clearance = clearanceFor(clearancesText, number);
  if (clearance === null) hard.push('no clearance for this pull request');
  else if (clearance !== pr.headRefOid) hard.push('the clearance is for a different head');
  const reported = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup.length : 0;
  if (!ciOff || reported > 0) hard.push(...checkProblems(pr.statusCheckRollup));
  if (ciOff && localRunFor(localRunsText, number, pr.headRefOid) !== 'pass')
    hard.push(
      'no recorded passing local run for this head, which is required while the checks are off',
    );
  const boxes = acceptanceBoxes(pr.body);
  if (boxes.unticked > 0) hard.push(`${String(boxes.unticked)} acceptance box(es) unticked`);
  if (boxes.total === 0) hard.push('no acceptance boxes in the pull request body');
  if (
    (pr.commits ?? []).some((c) =>
      TRAILER.test(`${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`),
    )
  )
    hard.push('a commit of this pull request carries a co-author trailer');

  // origin/main is fetched before every read of it. A failed fetch refuses the merge: a stale list could hide a guidance pull request.
  let fetched = true;
  try {
    await git(['fetch', '--quiet', 'origin', 'main']);
  } catch (error) {
    fetched = false;
    hard.push(`cannot fetch origin/main, so the guidance list cannot be checked: ${error.message}`);
  }
  const soft = [];
  if (fetched) {
    const list = await guidanceList(git);
    if (list === null)
      soft.push('the guidance list on main cannot be read, so guidance cannot be ruled out');
    else {
      // A list shorter than the count the pull request reports fails safe: the guidance gate applies.
      const { paths, complete } = await changedPaths({ gh, repo, number, pr });
      if (
        !complete ||
        touchesGuidance(
          paths.map((path) => ({ path })),
          list,
        )
      )
        soft.push(
          ...(Number.isInteger(appId)
            ? await checkRunProblems({ gh, repo, number, pr, appId, expected })
            : [`no evaluation app is configured, so no ${CHECK_NAME} check run can be required`]),
        );
    }
  }

  const reasons = [...hard, ...soft];
  if (hard.length > 0) return { merged: false, reasons };
  const overriding = soft.length > 0;
  if (
    overriding &&
    !(override && typeof override.reason === 'string' && override.reason.trim().length >= 10)
  )
    return { merged: false, reasons };
  if (overriding) {
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(
      log,
      `${JSON.stringify({ at: now().toISOString(), repo, pr: number, sha: pr.headRefOid, overrode: soft, reason: override.reason.trim() })}\n`,
    );
  }
  try {
    await gh([
      'pr',
      'merge',
      String(number),
      '--squash',
      '--match-head-commit',
      pr.headRefOid,
      '--repo',
      repo,
    ]);
  } catch (error) {
    return {
      merged: false,
      reasons: [...reasons, `the merge was refused by GitHub: ${error.message}`],
    };
  }
  // The squash commit is on main now. A trailer that GitHub added cannot be undone here, so it is reported loudly.
  const trailerFound = await mergeCommitHasTrailer(gh, repo, number);
  return { merged: true, reasons, overridden: overriding, trailerFound };
}

/**
 * Command line. The clearance file and the log must sit outside the repository. The pinned App id is taken from --app-id first and from the
 * KIT_EVALS_APP_ID environment variable only when the argument is absent. origin/main is fetched before the guidance list is read from it.
 */
export async function main(argv = process.argv.slice(2), env = process.env) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const root = opt('--repo-root') ?? process.cwd();
  const repo = opt('--repo');
  const number = Number(opt('--pr'));
  const clearances = opt('--clearances') ?? env.KIT_CLEARANCES;
  const logPath = opt('--log') ?? env.KIT_MERGE_LOG;
  const appText = opt('--app-id') ?? env.KIT_EVALS_APP_ID;
  const appId = appText === undefined || appText === '' ? undefined : Number(appText);
  const ciOff = argv.includes('--ci-off');
  const localRuns = opt('--local-runs') ?? env.KIT_LOCAL_RUNS;
  const harness = opt('--harness');
  const baseline = opt('--baseline');
  if (
    !repo ||
    !Number.isInteger(number) ||
    !clearances ||
    !logPath ||
    (appId !== undefined && (!Number.isInteger(appId) || !harness || !baseline)) ||
    (ciOff && !localRuns)
  ) {
    console.error(
      'usage: merge-helper --pr N --repo OWNER/NAME --clearances FILE --log FILE [--ci-off --local-runs FILE] [--app-id ID --harness SHA --baseline SHA] [--override-reason TEXT]',
    );
    return 2;
  }
  for (const p of [clearances, logPath, ...(ciOff ? [localRuns] : [])])
    if (!outsideRepo(p, root)) {
      console.error(`refused: ${p} is inside the repository`);
      return 2;
    }
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', env: withoutGitEnv() });
  const git = async (argv) =>
    execFileSync('git', argv, { cwd: root, encoding: 'utf8', env: withoutGitEnv() });
  const result = await mergeIfCleared({
    number,
    repo,
    gh,
    appId,
    clearancesText: readFileSync(clearances, 'utf8'),
    expected: { harness, baseline },
    git,
    log: logPath,
    override: opt('--override-reason') ? { reason: opt('--override-reason') } : null,
    ciOff,
    localRunsText: ciOff ? readFileSync(localRuns, 'utf8') : undefined,
  });
  if (!result.merged) {
    for (const r of result.reasons) console.error(`refused: ${r}`);
    return 1;
  }
  console.log(
    `merged pull request ${String(number)}${result.overridden ? ' (overridden, reason recorded in the log)' : ''}`,
  );
  if (result.trailerFound) {
    console.error('warning: the merge commit carries a co-author trailer');
    return 1;
  }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main();
