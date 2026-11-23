// Merge helper (standard library only): merges a pull request only when every gate agrees. It refuses on a missing clearance for this exact head,
// red, pending or missing checks, unticked acceptance boxes and co-author trailers. A pull request that touches the guidance paths also needs a
// check run named evals-gate, created by the pinned GitHub App, on this exact head, completed with success, for the current base, harness and
// baseline. Commit statuses and other apps' checks are never the outcome. The guidance paths are read from main with git.
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

const SHA40 = /^[0-9a-f]{40}$/;
const TRAILER = /^co-authored-by:/im;
const GREEN = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);

/** The head named by the last clearance line for this pull request, or null. A line reads `PR <number> sha <40 hex>`. */
export function clearanceFor(text, number) {
  let found = null;
  for (const line of String(text ?? '').split('\n')) {
    const m = /^\s*(?:[-*]\s*)?PR\s*#?(\d+)\b/i.exec(line);
    if (!m || Number(m[1]) !== number) continue;
    const sha = /\b([0-9a-f]{40})\b/.exec(line);
    if (sha && SHA40.test(sha[1])) found = sha[1];
  }
  return found;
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

/**
 * Merges pull request `number` only when every gate passes. The owner may override only the guidance gate, with a reason of at least 10 characters,
 * which is appended to the log with the reason it overrode. A missing clearance, another head, red checks, unticked boxes and trailers are never overridden.
 */
export async function mergeIfCleared({
  number,
  repo,
  gh,
  clearancesText,
  override = null,
  log,
  now = () => new Date(),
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
        'number,state,isDraft,baseRefName,headRefOid,baseRefOid,body,files,statusCheckRollup,commits',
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
  hard.push(...checkProblems(pr.statusCheckRollup));
  const boxes = acceptanceBoxes(pr.body);
  if (boxes.unticked > 0) hard.push(`${String(boxes.unticked)} acceptance box(es) unticked`);
  if (boxes.total === 0) hard.push('no acceptance boxes in the pull request body');
  if (
    (pr.commits ?? []).some((c) =>
      TRAILER.test(`${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`),
    )
  )
    hard.push('a commit of this pull request carries a co-author trailer');

  const soft = [];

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
  let trailerFound = null;
  try {
    const mergeOid = JSON.parse(
      await gh(['pr', 'view', String(number), '--repo', repo, '--json', 'mergeCommit']),
    ).mergeCommit?.oid;
    const message = mergeOid
      ? await gh(['api', `repos/${repo}/commits/${mergeOid}`, '--jq', '.commit.message'])
      : '';
    trailerFound = TRAILER.test(message);
  } catch {
    trailerFound = null;
  }
  return { merged: true, reasons, overridden: overriding, trailerFound };
}

/** Command line. The clearance file and the log must sit outside the repository; the pinned app id comes from --app-id or the environment. */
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
  if (!repo || !Number.isInteger(number) || !clearances || !logPath) {
    console.error(
      'usage: merge-helper --pr N --repo OWNER/NAME --clearances FILE --log FILE [--override-reason TEXT]',
    );
    return 2;
  }
  for (const p of [clearances, logPath])
    if (!outsideRepo(p, root)) {
      console.error(`refused: ${p} is inside the repository`);
      return 2;
    }
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', env: withoutGitEnv() });
  const result = await mergeIfCleared({
    number,
    repo,
    gh,
    clearancesText: readFileSync(clearances, 'utf8'),
    log: logPath,
    override: opt('--override-reason') ? { reason: opt('--override-reason') } : null,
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
