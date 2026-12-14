// Merge helper (standard library only): merges a pull request only when every gate agrees. It refuses on a missing clearance for this exact head,
// a missing security check of this exact head, a missing approval posted on the pull request for this exact head, red, pending or missing checks, unticked acceptance boxes and co-author trailers.
// For a pull request from a branch of this repository, a check is green when its latest run on this exact head succeeded (latest by start time, then by
// check run id); an earlier failed run that a later run replaced is printed and written to the log, never hidden. A pull request from a fork keeps
// the rule that every run of its required jobs succeeded. A pull request
// from a fork is never accepted on local run records, because its code is not run on a maintainer's machine, and with the checks on it needs the
// gates and emulator jobs of the ci workflow to have succeeded. While the workflows are switched off (--ci-off) a recorded passing
// local run of this exact head, with an independent full run and its log hashes, takes the place of the missing checks; a check that is reported must still be green. A priority 1
// change also needs its verification recorded, or a linked open issue for it. A pull request that touches the guidance paths also needs a
// check run named evals-gate, created by the pinned GitHub App, on this exact head, completed with success, for the current base, harness and
// baseline. Commit statuses and other apps' checks are never the outcome. The guidance paths are read from main with git.
import { execFileSync } from 'node:child_process';
import { appendFileSync, lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { withoutGitEnv } from './git-env.mjs';
import { isMain } from './is-main.mjs';

export const GUIDANCE_CONFIG = 'evals/gate/config.json';
export const CHECK_NAME = 'evals-gate';
// hygiene-allow: H4 the helper detects the co-author trailer that a commit can carry, so the word is needed
export const TRAILER = /^co-authored-by:/im;
const GREEN = new Set(['SUCCESS', 'NEUTRAL', 'SKIPPED']);
export const FORK_WORKFLOW = 'ci';
export const FORK_JOBS = ['gates', 'emulator'];

const CLEARANCE =
  /^\s*(?:[-*]\s*)?PR\s*#?(\d+)\s+sha\s+([0-9a-f]{40})(?:\s+(?:cleared|reviewed|pass))?\s*$/i;
const PASS_RECORD =
  /^\s*(?:[-*]\s*)?PR\s*#?\d+\s+sha\s+[0-9a-f]{40}\s+(?:local-run\s+pass|independent-run\s+pass\s+ci-log\s+[0-9a-f]{64}\s+emulator-log\s+[0-9a-f]{64}|verification\s+pass\s+log\s+[0-9a-f]{64}|security\s+pass)\s*$/i;

/**
 * False only for a line that is plainly about another pull request: it starts `PR <other number>`, and names neither this pull request number nor this
 * head anywhere. Every other line may speak about this pull request.
 */
function concerns(line, number, head) {
  const lower = line.toLowerCase();
  if ((lower.match(/[0-9a-f]{7,}/g) ?? []).some((hash) => head.startsWith(hash))) return true;
  const first = /^\s*(?:[-*]\s*)?PR\s*#?(\d+)/i.exec(line);
  if (first === null || Number(first[1]) === number) return true;
  return lower
    .replace(/[0-9a-f]{7,}/g, ' ')
    .split(/[^0-9]+/)
    .includes(String(number));
}

/**
 * The head that the clearances file clears for this pull request, or null. A clearance is exactly `PR <number> sha <40 hex>`, optionally followed by
 * `cleared`, `reviewed` or `pass`. Any later line that may speak about the pull request withdraws it until a new clearance line, whatever its words;
 * only a pass record and a line plainly about another pull request leave it. The wording of a withdrawal therefore does not matter.
 */
export function clearanceFor(text, number) {
  let found = null;
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    if (line.trim() === '') continue;
    const m = CLEARANCE.exec(line);
    if (m !== null && Number(m[1]) === number) found = m[2];
    else if (found !== null && !PASS_RECORD.test(line) && concerns(line, number, found))
      found = null;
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

/** The text after `PR <number> sha <40 hex> <kind> ` on the last such line for this pull request, when that line names this head; otherwise null. */
function lastRecord(text, number, head, kind) {
  const form = new RegExp(
    `^\\s*(?:[-*]\\s*)?PR\\s*#?(\\d+)\\s+sha\\s+([0-9a-f]{40})\\s+${kind}\\s+(.*?)\\s*$`,
    'i',
  );
  let last = null;
  for (const line of String(text ?? '').split('\n')) {
    const m = form.exec(line);
    if (m && Number(m[1]) === number) last = { sha: m[2], rest: m[3] };
  }
  return last && last.sha === head ? last.rest : null;
}

/**
 * 'pass' when the last independent run line for this pull request names this head and holds two different log hashes; otherwise 'fail' or null. A line reads
 * `PR <number> sha <40 hex> independent-run pass ci-log <64 hex> emulator-log <64 hex>`: a full `npm ci && npm run ci` and an emulator run made by
 * someone other than the author, with the SHA-256 of each log. The helper cannot check who made the run.
 */
export function independentRunFor(text, number, head) {
  const rest = lastRecord(text, number, head, 'independent-run');
  if (rest === null) return null;
  const m = /^pass\s+ci-log\s+([0-9a-f]{64})\s+emulator-log\s+([0-9a-f]{64})$/i.exec(rest);
  if (m) return m[1] === m[2] ? 'fail' : 'pass';
  return 'fail';
}

/** True when the last verification line for this pull request is a pass for this head: `... verification pass log <64 hex>`. */
function verifiedFor(text, number, head) {
  const rest = lastRecord(text, number, head, 'verification');
  return rest !== null && /^pass\s+log\s+[0-9a-f]{64}$/i.test(rest);
}

const SECURITY_PASS = /^\s*(?:[-*]\s*)?PR\s*#?(\d+)\s+sha\s+([0-9a-f]{40})\s+security\s+pass\s*$/i;

/**
 * True when the last line that can speak about the security check of this pull request is a pass for this head, in exactly the form
 * `PR <number> sha <40 hex> security pass`. Every line that names security counts, unless it is plainly about another pull request, so a withdrawal that is
 * mistyped (`security: fail`, a short hash, no number) still withdraws an earlier pass. The maintainer writes the file, outside the repository, after
 * checking the diff against the security checklist of the pull request template. Nothing in the pull request itself counts. The helper cannot check
 * who wrote a line.
 */
export function securityCheckedFor(text, number, head) {
  let passed = false;
  for (const line of String(text ?? '').split(/\r\n|\r|\n/)) {
    if (!/security/i.test(line)) continue;
    if (!concerns(line, number, head)) continue;
    const m = SECURITY_PASS.exec(line);
    passed = m !== null && Number(m[1]) === number && m[2] === head;
  }
  return passed;
}

const REFERENCE = /\b(refs|close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/gi;

/**
 * Why a priority 1 pull request may not merge yet; empty for any other. A pull request is priority 1 when it, or an issue its body or commits refer to,
 * carries the label `P1`. It merges when its verification is recorded for this head, or when its body names the open step as `Verification open: #<n>`,
 * an open issue that the pull request does not close.
 */
async function priorityProblems({ gh, repo, number, pr, recordsText }) {
  const text = [
    pr.body,
    ...(pr.commits ?? []).map((c) => `${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`),
  ].join('\n');
  const references = [...text.matchAll(REFERENCE)];
  const closed = new Set(references.filter((m) => m[1].toLowerCase() !== 'refs').map((m) => m[2]));
  const read = async (issue) =>
    JSON.parse(
      await gh([
        'api',
        `repos/${repo}/issues/${issue}`,
        '--jq',
        '{state: .state, labels: [.labels[].name]}',
      ]),
    );
  let urgent = (pr.labels ?? []).some((label) => label.name === 'P1');
  for (const issue of new Set(references.map((m) => m[2]))) {
    try {
      if ((await read(issue)).labels.includes('P1')) urgent = true;
    } catch {
      return [`cannot read issue #${issue}, so priority 1 cannot be ruled out`];
    }
  }
  if (!urgent || verifiedFor(recordsText, number, pr.headRefOid)) return [];
  const open = /^\s*Verification open:\s*#(\d+)\s*$/im.exec(String(pr.body))?.[1];
  if (open !== undefined && !closed.has(open)) {
    try {
      if ((await read(open)).state === 'open') return [];
    } catch {
      return [`cannot read issue #${open}, which should hold the open step of a priority 1 fix`];
    }
  }
  return [
    'priority 1: no recorded passing verification for this head, and no linked open issue (`Verification open: #<n>`) that this pull request leaves open',
  ];
}

/** The path with every link resolved, also for a file that does not exist yet; null for a link that leads nowhere. */
function realPath(path) {
  const full = resolve(path);
  try {
    return realpathSync.native(full);
  } catch {
    try {
      if (lstatSync(full).isSymbolicLink()) return null;
    } catch {
      // nothing is there yet: resolve the folder that holds it
    }
    const parent = dirname(full);
    if (parent === full) return full;
    const real = realPath(parent);
    return real === null ? null : join(real, basename(full));
  }
}

const leaves = (from, to) => {
  const rel = relative(from, to);
  return rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel);
};

/**
 * True when a path is outside the repository root, both as written and with its links resolved, so a clearance file or the log must not be kept inside
 * the repository.
 */
export function outsideRepo(path, root) {
  const real = realPath(path);
  const top = realPath(root);
  if (real === null || top === null) return false;
  const written = resolve(path);
  // the folder of the written path is resolved, so that a linked temporary folder does not hide a path inside the root
  const folder = realPath(dirname(written));
  return folder !== null && leaves(top, join(folder, basename(written))) && leaves(top, real);
}

/** Why the checks of a pull request from a fork do not show that its code ran: each required job needs a run, and every run of it a success. */
function forkCheckProblems(rollup) {
  const runs = Array.isArray(rollup) ? rollup : [];
  return FORK_JOBS.filter((job) => {
    const mine = runs.filter(
      (c) => c.__typename === 'CheckRun' && c.workflowName === FORK_WORKFLOW && c.name === job,
    );
    return !(
      mine.length > 0 && mine.every((c) => c.status === 'COMPLETED' && c.conclusion === 'SUCCESS')
    );
  }).map(
    (job) =>
      `a pull request from a fork needs the ${job} job of the ${FORK_WORKFLOW} workflow to have succeeded on this head`,
  );
}

/** The run and job id of a check run, read from its details URL (`.../actions/runs/<run>/job/<job>`). Null when the URL does not have them. */
function idsOf(check) {
  const m = /\/actions\/runs\/(\d+)(?:\/job\/(\d+))?/.exec(check.detailsUrl ?? '');
  return { runId: m?.[1] ?? null, jobId: m?.[2] ?? null };
}

/** When a check run started, in ms; null when it has no usable time (a queued run has none, or the zero time). Falls back to when it completed. */
function timeOf(check) {
  for (const text of [check.startedAt, check.completedAt]) {
    const at = typeof text === 'string' ? Date.parse(text) : Number.NaN;
    if (Number.isFinite(at) && at > Date.UTC(2000, 0, 1)) return at;
  }
  return null;
}

/**
 * Whether `a` is a later run than `b` of the same check: by start time (completion time when it has no start), then by check run id. A run with no
 * usable time cannot be shown to be older, so it counts as the latest.
 */
function laterThan(a, b) {
  const ta = timeOf(a);
  const tb = timeOf(b);
  if (ta !== tb) return ta === null || (tb !== null && ta > tb);
  const ia = BigInt(idsOf(a).jobId ?? idsOf(a).runId ?? 0);
  const ib = BigInt(idsOf(b).jobId ?? idsOf(b).runId ?? 0);
  return ia > ib;
}

const isRun = (c) => c.__typename !== 'StatusContext';

/**
 * For a pull request from a branch of this repository, a required check passes when its latest run on this exact head succeeded. Runs of one check
 * (the same workflow and name) are ordered by `laterThan`; an earlier run that did not succeed is set aside and returned, so that a past failure is
 * never hidden. A run that names another head is not counted at all. A commit status is read as it is.
 */
function latestRunChecks(rollup, head) {
  const here = rollup.filter(
    (c) => !isRun(c) || [c.headSha, c.head_sha].every((sha) => sha === undefined || sha === head),
  );
  const latest = new Map();
  for (const c of here.filter(isRun)) {
    const key = `${c.workflowName ?? ''}\u0000${c.name ?? ''}`;
    const held = latest.get(key);
    if (held === undefined || laterThan(c, held)) latest.set(key, c);
  }
  const ignored = here
    .filter(isRun)
    .filter((c) => latest.get(`${c.workflowName ?? ''}\u0000${c.name ?? ''}`) !== c)
    .filter((c) => !(c.status === 'COMPLETED' && GREEN.has(c.conclusion)))
    .map((c) => ({
      check: c.name ?? '',
      workflow: c.workflowName ?? '',
      ...idsOf(c),
      conclusion: c.status === 'COMPLETED' ? c.conclusion : c.status,
      startedAt: c.startedAt ?? null,
      completedAt: c.completedAt ?? null,
    }));
  return { counted: [...here.filter((c) => !isRun(c)), ...latest.values()], ignored };
}

/** One line for each failed run that a later run of the same check replaced, for the terminal and the merge note. */
export function describeIgnored(ignored) {
  return ignored.map(
    (r) =>
      `superseded failed run ignored: ${r.check} (${r.workflow}) run ${r.runId ?? 'unknown'} ${r.conclusion} started ${r.startedAt ?? 'unknown'} completed ${r.completedAt ?? 'unknown'}`,
  );
}

function checkProblems(rollup, { latestRun = false, head } = {}) {
  if (!Array.isArray(rollup) || rollup.length === 0)
    return { problems: ['no checks reported on this head'], ignored: [] };
  const { counted, ignored } = latestRun
    ? latestRunChecks(rollup, head)
    : { counted: rollup, ignored: [] };
  const notGreen = counted.filter((c) =>
    c.__typename === 'StatusContext'
      ? c.state !== 'SUCCESS'
      : !(c.status === 'COMPLETED' && GREEN.has(c.conclusion)),
  );
  return {
    problems: notGreen.length ? [`${String(notGreen.length)} check(s) not green on this head`] : [],
    ignored,
  };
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

const MAINTAINERS = new Set(['OWNER', 'COLLABORATOR']);
const lower = (login) => String(login ?? '').toLowerCase();

/**
 * Why the reviews of a pull request do not approve this head; empty when they do. The approval of a pull request that someone else opened, from a fork
 * or by a bot is a review in the state APPROVED on this commit by the owner or a collaborator who is not its author. The platform does not let an author
 * approve, so for a branch of the owner's own the owner's latest review of this commit decides: it is a review of type COMMENTED whose first line is
 * `Approved at <full sha>`, with a full stop at most. Any later review of this commit by the owner replaces it. In both cases a maintainer's request
 * for changes stands until the same maintainer approves; a comment or a dismissed later review does not lift it. A plain comment is not a review.
 */
export function approvalProblems({ reviews, pr, owner }) {
  const head = pr.headRefOid;
  const ordered = [...reviews].sort(
    (a, b) => String(a.submitted_at).localeCompare(String(b.submitted_at)) || a.id - b.id,
  );
  const mine = ordered.filter(
    (r) =>
      MAINTAINERS.has(r.author_association) && r.user?.type === 'User' && r.state !== 'PENDING',
  );
  // a comment changes no verdict; an approval, a request for changes and a dismissal do
  const verdicts = new Map();
  for (const r of mine) if (r.state !== 'COMMENTED') verdicts.set(lower(r.user.login), r);
  // only an approval lifts a request for changes
  const asking = new Set();
  for (const r of mine) {
    if (r.state === 'CHANGES_REQUESTED') asking.add(lower(r.user.login));
    if (r.state === 'APPROVED') asking.delete(lower(r.user.login));
  }
  const problems = [];
  if (asking.size > 0) problems.push('a maintainer has requested changes on this pull request');
  const author = lower(pr.author?.login);
  const own =
    author === lower(owner) && pr.author?.is_bot === false && pr.isCrossRepository === false;
  const last = mine.findLast((r) => lower(r.user.login) === lower(owner) && r.commit_id === head);
  const approved = own
    ? last !== undefined &&
      last.state === 'COMMENTED' &&
      last.author_association === 'OWNER' &&
      new RegExp(`^Approved at ${head}\\.?[ \\t]*(?:\\r?\\n|$)`).test(String(last.body))
    : author !== '' &&
      [...verdicts.values()].some(
        (r) => r.state === 'APPROVED' && r.commit_id === head && lower(r.user.login) !== author,
      );
  if (!approved)
    problems.push(
      own
        ? 'no approval of this head: the latest review of this commit by the owner is a comment review whose first line is "Approved at <full sha>"'
        : 'no approval of this head: the owner or a collaborator approves this commit in a review',
    );
  return problems;
}

/** The reviews of the pull request, page by page, checked against the approval rule. A list that cannot be read refuses. */
async function reviewProblems({ gh, repo, number, pr }) {
  let reviews;
  try {
    const raw = await gh([
      'api',
      '--paginate',
      `repos/${repo}/pulls/${String(number)}/reviews?per_page=100`,
      '--jq',
      '.[]',
    ]);
    reviews = String(raw)
      .split('\n')
      .filter((line) => line.trim() !== '')
      .map((line) => JSON.parse(line));
  } catch {
    return ['cannot read the reviews of the pull request, so no approval is shown'];
  }
  return approvalProblems({ reviews, pr, owner: String(repo).split('/')[0] });
}

/**
 * Merges pull request `number` only when every gate passes. The owner may override only the guidance gate, with a reason of at least 10 characters,
 * which is appended to the log with the reason it overrode. A missing clearance, security check or posted approval, another head, red checks, unticked boxes, local records for a fork and trailers are never overridden.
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
        'number,title,state,isDraft,isCrossRepository,author,baseRefName,headRefOid,baseRefOid,body,changedFiles,statusCheckRollup,commits,labels',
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
  if (!securityCheckedFor(clearancesText, number, pr.headRefOid))
    hard.push('no recorded passing security check by the maintainer for this head');
  if (ciOff && pr.isCrossRepository !== false)
    hard.push(
      'the pull request is not shown to be a branch of this repository: code from a fork is not run locally, so it merges only with the checks on',
    );
  const reported = Array.isArray(pr.statusCheckRollup) ? pr.statusCheckRollup.length : 0;
  let ignored = [];
  if (!ciOff || reported > 0) {
    // a branch of this repository: the latest run of each check decides; a fork keeps the rule that every run of its required jobs succeeded
    const checked = checkProblems(pr.statusCheckRollup, {
      latestRun: pr.isCrossRepository === false,
      head: pr.headRefOid,
    });
    hard.push(...checked.problems);
    ignored = checked.ignored;
  }
  if (pr.isCrossRepository !== false) hard.push(...forkCheckProblems(pr.statusCheckRollup));
  if (ciOff && localRunFor(localRunsText, number, pr.headRefOid) !== 'pass')
    hard.push(
      'no recorded passing local run for this head, which is required while the checks are off',
    );
  if (ciOff && independentRunFor(localRunsText, number, pr.headRefOid) !== 'pass')
    hard.push(
      'no recorded passing independent full run for this head with its two log hashes, which is required while the checks are off',
    );
  hard.push(...(await priorityProblems({ gh, repo, number, pr, recordsText: localRunsText })));
  hard.push(...(await reviewProblems({ gh, repo, number, pr })));
  const boxes = acceptanceBoxes(pr.body);
  if (boxes.unticked > 0) hard.push(`${String(boxes.unticked)} acceptance box(es) unticked`);
  if (boxes.total === 0) hard.push('no acceptance boxes in the pull request body');
  if (
    (pr.commits ?? []).some((c) =>
      TRAILER.test(`${c.messageHeadline ?? ''}\n${c.messageBody ?? ''}`),
    )
  )
    hard.push('a commit of this pull request carries a co-author trailer');
  if (TRAILER.test(`${pr.title}\n${pr.body}`))
    hard.push(
      'the title or body of this pull request, which become the commit, carry a co-author trailer',
    );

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
  if (hard.length > 0) return { merged: false, reasons, ignored };
  const overriding = soft.length > 0;
  if (
    overriding &&
    !(override && typeof override.reason === 'string' && override.reason.trim().length >= 10)
  )
    return { merged: false, reasons, ignored };
  if (ignored.length > 0) {
    // every failed run that a later run replaced is written down before the merge, so the merge note can quote it
    mkdirSync(dirname(log), { recursive: true });
    appendFileSync(
      log,
      `${JSON.stringify({ at: now().toISOString(), repo, pr: number, sha: pr.headRefOid, superseded: ignored })}\n`,
    );
  }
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
      // the message is given in full: in its own default message GitHub can add a co-author line
      '--subject',
      `${pr.title} (#${String(number)})`,
      '--body',
      String(pr.body).replace(/\r\n?/g, '\n'),
      '--repo',
      repo,
    ]);
  } catch (error) {
    return {
      merged: false,
      reasons: [...reasons, `the merge was refused by GitHub: ${error.message}`],
      ignored,
    };
  }
  // The squash commit is on main now. A trailer that GitHub added cannot be undone here, so it is reported loudly.
  const trailerFound = await mergeCommitHasTrailer(gh, repo, number);
  return { merged: true, reasons, overridden: overriding, trailerFound, ignored };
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
  let root = opt('--repo-root') ?? process.cwd();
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
  try {
    // the top folder, so that a run from a subfolder does not make the rest of the repository look outside
    root = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: root,
      encoding: 'utf8',
      env: withoutGitEnv(),
      stdio: ['ignore', 'pipe', 'ignore'],
    }).replace(/\n$/, '');
  } catch {
    console.error('refused: cannot find the top folder of the repository');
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
    localRunsText: localRuns ? readFileSync(localRuns, 'utf8') : undefined,
  });
  for (const line of describeIgnored(result.ignored ?? [])) console.error(line);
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
