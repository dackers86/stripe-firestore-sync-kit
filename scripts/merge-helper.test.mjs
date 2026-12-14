import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withoutGitEnv } from './git-env.mjs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mergeIfCleared,
  clearanceFor,
  localRunFor,
  independentRunFor,
  securityCheckedFor,
  outsideRepo,
  describeIgnored,
  GUIDANCE_CONFIG,
  CHECK_NAME,
} from './merge-helper.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'd'.repeat(40);
const OTHER = 'b'.repeat(40);
const HARNESS = 'e'.repeat(40);
const BASELINE = 'f'.repeat(40);
const APP_ID = 12345;
const OTHER_APP = 99999;
const NOW = new Date('2026-11-23T08:00:00Z');
const HEAD_TIME = '2026-11-23T07:00:00Z';
const EXTERNAL = `7:${BASE}:${HARNESS}:${BASELINE}`;
const GREEN = [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }];
const BODY =
  '## Description\nx\n\n## Acceptance criteria\n- [x] one\n- [x] two\n\n## Testing\nRun `npm run ci`.\n';
const SECURITY = `PR 7 sha ${SHA} security pass\n`;
const CLEAR = `PR 7 sha ${SHA} reviewed\n${SECURITY}`;
const CONFIG = JSON.stringify({ guidance_paths: ['AGENTS.md', 'okf/'] });
const review = (over = {}) => ({
  id: 1,
  user: { login: 'owner', type: 'User' },
  author_association: 'OWNER',
  state: 'COMMENTED',
  commit_id: SHA,
  body: `Approved at ${SHA}`,
  submitted_at: '2026-11-23T07:30:00Z',
  ...over,
});
const PR = (over = {}) => ({
  changedFiles: (over.files ?? [{ path: 'src/a.ts' }]).length,
  number: 7,
  title: 'feat: x',
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  author: { login: 'owner', is_bot: false },
  baseRefName: 'main',
  headRefOid: SHA,
  baseRefOid: BASE,
  body: BODY,
  files: [{ path: 'src/a.ts' }],
  statusCheckRollup: GREEN,
  commits: [{ messageHeadline: 'feat: x', messageBody: '' }],
  ...over,
});
const RUN = (over = {}) => ({
  name: CHECK_NAME,
  app: { id: APP_ID },
  head_sha: SHA,
  status: 'completed',
  conclusion: 'success',
  started_at: '2026-11-23T07:30:00Z',
  completed_at: '2026-11-23T07:40:00Z',
  external_id: EXTERNAL,
  ...over,
});

// Fake gh: serves the PR, the check runs of the head (one JSON object per line, as --jq '.check_runs[]' prints them, and only the first 30 unless
// --paginate is given), the head commit time and the merge commit; records every merge.
function fakeGh(
  pr,
  {
    checkRuns = [RUN()],
    headTime = HEAD_TIME,
    message = 'feat: x\n',
    issues = {},
    reviews = [review()],
  } = {},
) {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    const path =
      args.find(
        (a) => a.includes('/check-runs') || a.includes('/commits/') || a.includes('/pulls/'),
      ) ??
      args.find((a) => a.includes('/issues/')) ??
      '';
    if (args[0] === 'api' && path.includes('/issues/')) {
      const issue = issues[path.split('/issues/')[1]];
      if (issue === undefined) throw new Error('not found');
      return JSON.stringify(issue);
    }
    if (args[0] === 'api' && path.includes('/pulls/') && path.includes('/reviews')) {
      if (reviews === null) throw new Error('cannot list reviews');
      return (args.includes('--paginate') ? reviews : reviews.slice(0, 30))
        .map((r) => JSON.stringify(r))
        .join('\n');
    }
    if (args[0] === 'api' && path.includes('/pulls/') && path.includes('/files')) {
      const all = (pr.files ?? []).map((f) => f.path);
      return (args.includes('--paginate') ? all : all.slice(0, 30)).join('\n');
    }
    if (args[0] === 'pr' && args[1] === 'view' && args.includes('mergeCommit'))
      return JSON.stringify({ mergeCommit: { oid: 'c'.repeat(40) } });
    if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify(pr);
    if (args[0] === 'pr' && args[1] === 'merge') return '';
    if (args[0] === 'api' && path.includes('/check-runs')) {
      const runs = args.includes('--paginate') ? checkRuns : checkRuns.slice(0, 30);
      return runs.map((r) => JSON.stringify(r)).join('\n');
    }
    if (args[0] === 'api' && args.includes('.commit.committer.date')) return headTime;
    if (args[0] === 'api' && args.includes('.commit.message')) return message;
    throw new Error(`unexpected gh call ${args.join(' ')}`);
  };
  gh.calls = calls;
  gh.merges = () => calls.filter((c) => c[0] === 'pr' && c[1] === 'merge');
  return gh;
}
// A fake git runner: records every call; a fetch succeeds unless told otherwise, and the config is read from origin/main.
function fakeGit({ config = CONFIG, fetchFails = false } = {}) {
  const calls = [];
  const git = async (argv) => {
    calls.push(argv);
    if (argv[0] === 'fetch') {
      if (fetchFails) throw new Error('fetch refused');
      return '';
    }
    if (argv[0] === 'show' && argv[1] === `origin/main:${GUIDANCE_CONFIG}`) {
      if (config === null) throw new Error('no such path on origin/main');
      return config;
    }
    throw new Error(`unexpected git call ${argv.join(' ')}`);
  };
  git.calls = calls;
  return git;
}

async function attempt(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-helper-'));
  const log = join(dir, 'merge.log');
  const pr = over.pr ?? PR();
  const gh = over.gh ?? fakeGh(pr, over.ghOpts);
  try {
    const rest = { ...over };
    delete rest.pr;
    delete rest.ghOpts;
    delete rest.git;
    const result = await mergeIfCleared({
      number: 7,
      repo: 'owner/repo',
      gh,
      appId: APP_ID,
      clearancesText: CLEAR,
      expected: { harness: HARNESS, baseline: BASELINE },
      git: over.git ?? fakeGit(),
      override: null,
      log,
      now: () => NOW,
      ...rest,
    });
    let logText = '';
    try {
      logText = readFileSync(log, 'utf8');
    } catch {
      logText = '';
    }
    return { ...result, gh, log, logText };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const guidancePr = () => PR({ files: [{ path: 'AGENTS.md' }] });

test('no clearance refuses, and nothing is merged', async () => {
  const r = await attempt({ clearancesText: '' });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /no clearance/.test(x)),
    r.reasons.join('; '),
  );
  assert.equal(r.gh.merges().length, 0);
});

test('a clearance for another head refuses', async () => {
  const r = await attempt({ clearancesText: `PR 7 sha ${OTHER}\n` });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /different head/.test(x)),
    r.reasons.join('; '),
  );
  assert.equal(r.gh.merges().length, 0);
});

test('a clearance is read per pull request, the last line for the PR wins', () => {
  assert.equal(clearanceFor(`PR 8 sha ${SHA}\n`, 7), null);
  assert.equal(clearanceFor(`PR 7 sha ${OTHER}\nPR 7 sha ${SHA}\n`, 7), SHA);
});

test('red, pending and missing checks refuse', async () => {
  for (const rollup of [
    [{ __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' }],
    [{ __typename: 'CheckRun', name: 'ci', status: 'IN_PROGRESS', conclusion: '' }],
    [{ __typename: 'StatusContext', context: 'ci', state: 'PENDING' }],
    [],
  ]) {
    const r = await attempt({ pr: PR({ statusCheckRollup: rollup }) });
    assert.equal(r.merged, false, JSON.stringify(rollup));
    assert.equal(r.gh.merges().length, 0);
  }
});

test('an unticked acceptance box refuses', async () => {
  const r = await attempt({ pr: PR({ body: BODY.replace('- [x] two', '- [ ] two') }) });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /unticked/.test(x)),
    r.reasons.join('; '),
  );
});

test("a guidance pull request refuses unless the pinned app's evals-gate check run passes for this exact head and inputs", async () => {
  const earlierFail = RUN({
    started_at: '2026-11-23T07:10:00Z',
    completed_at: '2026-11-23T07:15:00Z',
    conclusion: 'failure',
  });
  const cases = {
    'no check run': [],
    'in progress': [RUN({ status: 'in_progress', conclusion: null, completed_at: null })],
    failure: [RUN({ conclusion: 'failure' })],
    neutral: [RUN({ conclusion: 'neutral' })],
    cancelled: [RUN({ conclusion: 'cancelled' })],
    'another app with the same name, and nothing from the pinned app': [
      RUN({ app: { id: OTHER_APP } }),
    ],
    'another head': [RUN({ head_sha: OTHER })],
    'other base, harness or baseline in external id': [
      RUN({ external_id: `7:${OTHER}:${HARNESS}:${BASELINE}` }),
    ],
    'completed before the head commit': [
      RUN({ completed_at: '2026-11-23T06:00:00Z', started_at: '2026-11-23T05:50:00Z' }),
    ],
    'an earlier failure on the same head, then a later pass': [
      earlierFail,
      RUN({ started_at: '2026-11-23T07:20:00Z' }),
    ],
    'a pass, then an in-progress rerun on the same head': [
      RUN(),
      RUN({
        started_at: '2026-11-23T07:50:00Z',
        status: 'in_progress',
        conclusion: null,
        completed_at: null,
      }),
    ],
    'a failure on the second page of 35 runs': [
      ...Array.from({ length: 34 }, (_, i) =>
        RUN({
          started_at: `2026-11-23T07:${String(10 + (i % 40)).padStart(2, '0')}:00Z`,
          completed_at: '2026-11-23T07:40:00Z',
        }),
      ),
      RUN({ conclusion: 'failure', started_at: '2026-11-23T06:55:00Z' }),
    ],
  };
  for (const [name, checkRuns] of Object.entries(cases)) {
    const r = await attempt({ pr: guidancePr(), ghOpts: { checkRuns } });
    assert.equal(r.merged, false, name);
    assert.equal(r.gh.merges().length, 0, name);
  }
});

test("every pinned run on the head must pass; another app's failure neither satisfies nor blocks", async () => {
  const r = await attempt({
    pr: guidancePr(),
    ghOpts: {
      checkRuns: [
        RUN({ started_at: '2026-11-23T07:10:00Z' }),
        RUN({ app: { id: OTHER_APP }, conclusion: 'failure', started_at: '2026-11-23T07:50:00Z' }),
      ],
    },
  });
  assert.equal(r.merged, true, r.reasons.join('; '));
});

test('pagination: 35 passing runs on the head are all read and merge', async () => {
  const many = Array.from({ length: 35 }, (_, i) =>
    RUN({ started_at: `2026-11-23T07:${String(10 + i).padStart(2, '0')}:00Z` }),
  );
  const r = await attempt({ pr: guidancePr(), ghOpts: { checkRuns: many } });
  assert.equal(r.merged, true, r.reasons.join('; '));
  assert.ok(
    r.gh.calls.some((c) => c.includes('--paginate')),
    'the runs are requested with --paginate',
  );
});

test('a commit status named evals-gate is never read as the outcome', async () => {
  const pr = guidancePr();
  const r = await attempt({
    pr: PR({
      files: [{ path: 'AGENTS.md' }],
      statusCheckRollup: [
        ...GREEN,
        { __typename: 'StatusContext', context: 'evals-gate', state: 'SUCCESS' },
      ],
    }),
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, false, 'a forged status with no check run must not merge');
  assert.equal(pr.files[0].path, 'AGENTS.md');
});

test('a guidance pull request with a passing evals-gate check run from the pinned app merges once', async () => {
  const r = await attempt({ pr: guidancePr() });
  assert.equal(r.merged, true, r.reasons.join('; '));
  assert.equal(r.gh.merges().length, 1);
});

test('the guidance list comes from main, so a file named there is guidance', async () => {
  const git = fakeGit({ config: JSON.stringify({ guidance_paths: ['NOTES.md'] }) });
  const r = await attempt({
    pr: PR({ files: [{ path: 'NOTES.md' }] }),
    git,
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, false);
  assert.ok(git.calls.some((c) => c[0] === 'show' && c[1] === `origin/main:${GUIDANCE_CONFIG}`));
  assert.ok(
    r.reasons.some((x) => /evals-gate/.test(x)),
    r.reasons.join('; '),
  );
});

test('an unreadable guidance list on main refuses, so nothing is waved through', async () => {
  const r = await attempt({ git: fakeGit({ config: null }) });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /guidance list/.test(x)),
    r.reasons.join('; '),
  );
});

test('a pull request that does not touch the guidance merges without a check run', async () => {
  const r = await attempt({ ghOpts: { checkRuns: [] } });
  assert.equal(r.merged, true, r.reasons.join('; '));
});

test('an override merges a guidance pull request that has no passing check, and records its reason', async () => {
  const r = await attempt({
    pr: guidancePr(),
    ghOpts: { checkRuns: [] },
    override: { reason: 'owner reviewed the wording change by hand' },
  });
  assert.equal(r.merged, true, r.reasons.join('; '));
  const entry = JSON.parse(r.logText.trim().split('\n').pop());
  assert.equal(entry.reason, 'owner reviewed the wording change by hand');
  assert.equal(entry.sha, SHA);
  assert.equal(r.gh.merges().length, 1);
});

test('an override cannot skip a missing clearance or an unticked box', async () => {
  const r1 = await attempt({ clearancesText: '', override: { reason: 'owner says so anyway' } });
  assert.equal(r1.merged, false);
  const r2 = await attempt({
    pr: PR({ body: BODY.replace('- [x] one', '- [ ] one') }),
    override: { reason: 'owner says so anyway' },
  });
  assert.equal(r2.merged, false);
});

test('a clean pull request merges exactly once, matched to its head', async () => {
  const r = await attempt();
  assert.equal(r.merged, true, r.reasons.join('; '));
  assert.equal(r.gh.merges().length, 1);
  const merge = r.gh.merges()[0];
  assert.deepEqual(merge.slice(0, 4), ['pr', 'merge', '7', '--squash']);
  assert.ok(merge.includes('--match-head-commit') && merge.includes(SHA));
});

test('the merge gives GitHub the whole commit message, so that it writes none of its own', async () => {
  const r = await attempt({ pr: PR({ body: BODY.replaceAll('\n', '\r\n') }) });
  const merge = r.gh.merges()[0];
  assert.equal(merge[merge.indexOf('--subject') + 1], 'feat: x (#7)');
  assert.equal(merge[merge.indexOf('--body') + 1], BODY);
});

test('a co-author trailer in the body, which becomes the commit message, refuses', async () => {
  // hygiene-allow: H4 the test feeds the co-author trailer to the helper, so the word is needed
  const r = await attempt({ pr: PR({ body: `${BODY}\nCo-authored-by: Someone <a@b.c>\n` }) });
  assert.equal(r.merged, false);
  assert.equal(r.gh.merges().length, 0);
});

test('a co-author trailer in a commit of the pull request refuses before the merge', async () => {
  const r = await attempt({
    pr: PR({
      // hygiene-allow: H4 the test feeds the co-author trailer to the helper, so the word is needed
      commits: [{ messageHeadline: 'feat: x', messageBody: 'Co-authored-by: Someone <a@b.c>' }],
    }),
  });
  assert.equal(r.merged, false);
  assert.equal(r.gh.merges().length, 0);
});

test('a merge commit with a co-author trailer is reported after the merge', async () => {
  // hygiene-allow: H4 the test feeds the co-author trailer to the helper, so the word is needed
  const r = await attempt({ ghOpts: { message: 'feat: x\n\nCo-authored-by: Someone <a@b.c>\n' } });
  assert.equal(r.merged, true);
  assert.equal(r.trailerFound, true);
});

test('the clearance and verdict files must sit outside the repository', () => {
  assert.equal(outsideRepo('/repo/ops/x.md', '/repo'), false);
  assert.equal(outsideRepo('/elsewhere/x.md', '/repo'), true);
});

test('the helper fetches origin/main before it reads the guidance list, and refuses when the fetch fails', async () => {
  const git = fakeGit();
  const r = await attempt({ pr: guidancePr(), git, ghOpts: { checkRuns: [RUN()] } });
  assert.deepEqual(git.calls[0], ['fetch', '--quiet', 'origin', 'main'], 'the fetch comes first');
  assert.equal(git.calls[1][0], 'show', 'the read comes after the fetch');
  assert.equal(r.merged, true, r.reasons.join('; '));
});

test('a failed fetch of origin/main refuses the merge, and the guidance list is not read', async () => {
  const git = fakeGit({ fetchFails: true });
  const r = await attempt({ pr: guidancePr(), git, ghOpts: { checkRuns: [RUN()] } });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /cannot fetch origin\/main/.test(x)),
    r.reasons.join('; '),
  );
  assert.equal(git.calls.filter((c) => c[0] === 'show').length, 0);
  assert.equal(r.gh.merges().length, 0);
});

test('a failed fetch refuses even a pull request that does not touch the guidance', async () => {
  const git = fakeGit({ fetchFails: true });
  const r = await attempt({ git });
  assert.equal(r.merged, false);
});

const many = (n, extra = {}) =>
  Array.from({ length: n }, (_, i) => ({ path: `src/file${i}.ts`, ...extra }));

test('a guidance file on the second page of a list longer than one page is found', async () => {
  const files = [...many(110), { path: 'AGENTS.md' }, ...many(10, {})].map((f, i) =>
    i === 110 ? { path: 'AGENTS.md' } : f,
  );
  const git = fakeGit();
  const r = await attempt({
    pr: PR({ files, changedFiles: files.length }),
    git,
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /evals-gate/.test(x)),
    r.reasons.join('; '),
  );
  assert.ok(
    r.gh.calls.some((c) => c.includes('--paginate') && c.some((a) => a.includes('/files'))),
    'the files are listed with --paginate',
  );
});

test('a changed-file list shorter than the pull request reports fails safe: the guidance gate applies', async () => {
  const r = await attempt({
    pr: PR({ files: [{ path: 'src/a.ts' }, { path: 'src/b.ts' }], changedFiles: 5 }),
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /evals-gate/.test(x)),
    r.reasons.join('; '),
  );
});

test('an exact changed-file list of non-guidance files merges, however many pages it takes', async () => {
  const r = await attempt({
    pr: PR({ files: many(120), changedFiles: 120 }),
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, true, r.reasons.join('; '));
});

const CI_LOG = '1'.repeat(64);
const EMU_LOG = '2'.repeat(64);
const independent = (sha = SHA, result = 'pass', ci = CI_LOG, emu = EMU_LOG) =>
  `PR 7 sha ${sha} independent-run ${result} ci-log ${ci} emulator-log ${emu}\n`;
const PASS = `PR 7 sha ${SHA} local-run pass\n${independent()}`;
const noChecks = () => PR({ statusCheckRollup: [] });
const offAttempt = (over = {}) =>
  attempt({ pr: noChecks(), ciOff: true, localRunsText: PASS, ...over });

test('with the checks off, a merge needs a recorded passing local run of this exact head', async () => {
  const ok = await offAttempt();
  assert.equal(ok.merged, true, ok.reasons.join('; '));
  assert.equal(ok.gh.merges().length, 1);
  for (const localRunsText of [
    '',
    `PR 7 sha ${OTHER} local-run pass\n`,
    `PR 8 sha ${SHA} local-run pass\n`,
    `PR 7 sha ${SHA} local-run fail\n`,
    `${PASS}PR 7 sha ${SHA} local-run fail\n`,
    `PR 7 sha ${SHA} reviewed\n`,
    undefined,
  ]) {
    const r = await offAttempt({ localRunsText });
    assert.equal(r.merged, false, String(localRunsText));
    assert.ok(
      r.reasons.some((x) => /local run/.test(x)),
      r.reasons.join('; '),
    );
    assert.equal(r.gh.merges().length, 0);
  }
});

test('with the checks off, a check that is reported and not green still refuses', async () => {
  const r = await offAttempt({
    pr: PR({
      statusCheckRollup: [
        { __typename: 'CheckRun', name: 'ci', status: 'COMPLETED', conclusion: 'FAILURE' },
      ],
    }),
  });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /not green/.test(x)),
    r.reasons.join('; '),
  );
});

test('a local run never replaces missing checks unless the checks are declared off', async () => {
  const r = await attempt({ pr: noChecks(), localRunsText: PASS });
  assert.equal(r.merged, false);
  assert.ok(
    r.reasons.some((x) => /no checks/.test(x)),
    r.reasons.join('; '),
  );
});

test('with the checks off, the clearance is still required, and a local run line is not a clearance', async () => {
  assert.equal(clearanceFor(PASS, 7), null);
  for (const clearancesText of ['', PASS, `PR 7 sha ${OTHER}\n`]) {
    const r = await offAttempt({ clearancesText });
    assert.equal(r.merged, false, clearancesText);
    assert.equal(r.gh.merges().length, 0);
  }
});

test('an override cannot skip a missing local run', async () => {
  const r = await offAttempt({
    localRunsText: '',
    override: { reason: 'a reason of a sufficient length' },
  });
  assert.equal(r.merged, false);
  assert.equal(r.gh.merges().length, 0);
});

test('a local run record is read per pull request and head, and the last line for the pull request wins', () => {
  assert.equal(localRunFor(PASS, 7, SHA), 'pass');
  assert.equal(localRunFor(PASS, 7, OTHER), null);
  assert.equal(localRunFor(`${PASS}PR 7 sha ${OTHER} local-run pass\n`, 7, SHA), null);
  assert.equal(localRunFor(`PR 7 sha ${SHA} local-run passed\n`, 7, SHA), null);
});

test('a guidance pull request with no evaluation app configured refuses, and only an override merges it', async () => {
  const pr = PR({ files: [{ path: 'AGENTS.md' }], statusCheckRollup: [] });
  const no = await offAttempt({ pr, appId: undefined });
  assert.equal(no.merged, false);
  assert.ok(
    no.reasons.some((x) => /no evaluation app/.test(x)),
    no.reasons.join('; '),
  );
  const yes = await offAttempt({
    pr,
    appId: undefined,
    override: { reason: 'local evaluation verdict read by hand' },
  });
  assert.equal(yes.merged, true, yes.reasons.join('; '));
  assert.match(yes.logText, /no evaluation app/);
});

test('with the checks off, a merge needs a recorded independent full run of this head, with the hashes of its logs', async () => {
  const local = `PR 7 sha ${SHA} local-run pass\n`;
  for (const extra of [
    '',
    independent(OTHER),
    independent(SHA, 'fail'),
    `${independent()}${independent(SHA, 'fail')}`,
    independent(SHA, 'pass', CI_LOG, CI_LOG),
    independent(SHA, 'pass', 'abc', EMU_LOG),
    `PR 7 sha ${SHA} independent-run pass\n`,
    independent().replace('PR 7', 'PR 8'),
  ]) {
    const r = await offAttempt({
      localRunsText: local + extra,
      override: { reason: 'a reason of a sufficient length' },
    });
    assert.equal(r.merged, false, extra);
    assert.ok(
      r.reasons.some((x) => /independent/.test(x)),
      r.reasons.join('; '),
    );
    assert.equal(r.gh.merges().length, 0);
  }
  assert.equal(independentRunFor(independent(), 7, SHA), 'pass');
  assert.equal(clearanceFor(independent(), 7), null);
});

const p1Pr = (body = `${BODY}\nRefs #12\n`) => PR({ statusCheckRollup: [], body });
const P1 = { state: 'open', labels: ['P1'] };
const verified = `PR 7 sha ${SHA} verification pass log ${'3'.repeat(64)}\n`;
const refused = (r, why) => {
  assert.equal(r.merged, false, r.reasons.join('; '));
  assert.ok(
    r.reasons.some((x) => why.test(x)),
    r.reasons.join('; '),
  );
  assert.equal(r.gh.merges().length, 0);
};

test('a priority 1 pull request refuses until its verification is recorded for this head', async () => {
  const labelled = PR({ statusCheckRollup: [], labels: [{ name: 'P1' }] });
  for (const [pr, ghOpts] of [
    [p1Pr(), { issues: { 12: P1 } }],
    [labelled, {}],
  ]) {
    const override = { reason: 'a reason of a sufficient length' };
    refused(await offAttempt({ pr, ghOpts, override }), /priority 1/);
    for (const line of [
      verified.replace(SHA, OTHER),
      verified.replace(' pass ', ' fail '),
      `PR 7 sha ${SHA} verification pass\n`,
    ])
      refused(await offAttempt({ pr, ghOpts, localRunsText: PASS + line }), /priority 1/);
    const ok = await offAttempt({ pr, ghOpts, localRunsText: PASS + verified });
    assert.equal(ok.merged, true, ok.reasons.join('; '));
  }
  assert.equal(clearanceFor(verified, 7), null);
});

test('a priority 1 pull request may merge with its open step as a linked open issue, which it does not close', async () => {
  const pr = p1Pr(`${BODY}\nRefs #12\nVerification open: #13\n`);
  const issues = (state) => ({ issues: { 12: P1, 13: { state, labels: [] } } });
  const ok = await offAttempt({ pr, ghOpts: issues('open') });
  assert.equal(ok.merged, true, ok.reasons.join('; '));
  refused(await offAttempt({ pr, ghOpts: issues('closed') }), /priority 1/);
  refused(await offAttempt({ pr, ghOpts: { issues: { 12: P1 } } }), /priority 1|cannot read/);
  const closes = p1Pr(`${BODY}\nCloses #12\nVerification open: #12\n`);
  refused(await offAttempt({ pr: closes, ghOpts: { issues: { 12: P1 } } }), /priority 1/);
});

test('a referenced issue that cannot be read refuses, and one without priority 1 changes nothing', async () => {
  refused(await offAttempt({ pr: p1Pr(), ghOpts: {} }), /cannot read issue #12/);
  const other = await offAttempt({
    pr: p1Pr(),
    ghOpts: { issues: { 12: { state: 'open', labels: ['P2'] } } },
  });
  assert.equal(other.merged, true, other.reasons.join('; '));
});

test('without a recorded security check of this exact head nothing is merged, with the checks on or off, and no override helps', async () => {
  const cleared = `PR 7 sha ${SHA} reviewed\n`;
  const reason = /security check by the maintainer/;
  for (const [label, clearancesText] of [
    ['none', cleared],
    ['another head', `${cleared}PR 7 sha ${OTHER} security pass\n`],
    ['another pull request', `${cleared}PR 8 sha ${SHA} security pass\n`],
    ['failed', `${cleared}PR 7 sha ${SHA} security fail\n`],
    ['withdrawn', `${CLEAR}PR 7 sha ${SHA} security fail\n`],
    ['moved to another head', `${CLEAR}PR 7 sha ${OTHER} security pass\n`],
    ['more words', `${cleared}PR 7 sha ${SHA} security pass pending\n`],
    ['no result', `${cleared}PR 7 sha ${SHA} security\n`],
    ['inside a sentence', `${cleared}the author says PR 7 sha ${SHA} security pass\n`],
  ]) {
    for (const over of [
      { clearancesText },
      { clearancesText, override: { reason: 'owner says so anyway' } },
    ]) {
      const gh = fakeGh(PR());
      const r = await attempt({ ...over, gh });
      assert.equal(r.merged, false, label);
      assert.ok(
        r.reasons.some((x) => reason.test(x)),
        label,
      );
      assert.equal(gh.merges().length, 0, label);
    }
    const off = await offAttempt({ clearancesText });
    assert.ok(
      off.reasons.some((x) => reason.test(x)),
      `${label}, checks off`,
    );
  }
});

test('a tick or a record line in the pull request body or a commit is not a security check', async () => {
  const line = `PR 7 sha ${SHA} security pass`;
  const r = await attempt({
    clearancesText: `PR 7 sha ${SHA} reviewed\n`,
    pr: PR({
      body: `${BODY}\n## Security checklist\n- [x] checked\n${line}\n`,
      commits: [{ messageHeadline: 'feat: x', messageBody: line }],
    }),
  });
  assert.equal(r.merged, false);
});

test('a security line is read as its own record and never as a clearance', async () => {
  const only = `PR 7 sha ${SHA} security pass\n`;
  assert.equal(clearanceFor(only, 7), null);
  assert.equal(clearanceFor(`PR 7 sha ${SHA}\nPR 7 sha ${OTHER} security pass\n`, 7), SHA);
  assert.equal(securityCheckedFor(only, 7, SHA), true);
  assert.equal(securityCheckedFor(`- PR #7 sha ${SHA} Security PASS`, 7, SHA), true);
  assert.equal(securityCheckedFor(only, 7, OTHER), false);
  assert.equal(securityCheckedFor(undefined, 7, SHA), false);
  const r = await attempt({ clearancesText: only });
  assert.ok(r.reasons.includes('no clearance for this pull request'));
});

test('a pull request from a fork, or one not shown to be a branch of this repository, is never merged on local run records', async () => {
  for (const isCrossRepository of [true, undefined, null, 'false']) {
    for (const override of [null, { reason: 'owner says so anyway' }]) {
      const pr = PR({ statusCheckRollup: [], isCrossRepository });
      const gh = fakeGh(pr);
      const r = await offAttempt({ pr, gh, override });
      assert.equal(r.merged, false, String(isCrossRepository));
      assert.ok(r.reasons.some((x) => /from a fork is not run locally/.test(x)));
      assert.equal(gh.merges().length, 0);
    }
  }
});

const job = (name, over = {}) => ({
  __typename: 'CheckRun',
  workflowName: 'ci',
  name,
  status: 'COMPLETED',
  conclusion: 'SUCCESS',
  ...over,
});
const FORK_GREEN = [job('gates'), job('emulator')];

test('a pull request from a fork merges with the checks on and green, after the security check', async () => {
  const pr = PR({ isCrossRepository: true, statusCheckRollup: FORK_GREEN });
  const gh = fakeGh(pr, { reviews: [approve()] });
  const r = await attempt({ pr, gh });
  assert.equal(r.merged, true, r.reasons.join('; '));
  assert.ok(gh.calls[0].at(-1).split(',').includes('isCrossRepository'));
});

test('a pull request from a fork refuses unless both jobs of the ci workflow ran and succeeded', async () => {
  for (const [label, statusCheckRollup] of [
    ['only a skipped check', [job('gates', { conclusion: 'SKIPPED' })]],
    ['both skipped', FORK_GREEN.map((c) => ({ ...c, conclusion: 'SKIPPED' }))],
    ['both neutral', FORK_GREEN.map((c) => ({ ...c, conclusion: 'NEUTRAL' }))],
    [
      'an unrelated green status',
      [{ __typename: 'StatusContext', context: 'x', state: 'SUCCESS' }],
    ],
    [
      'green statuses with the job names',
      ['gates', 'emulator'].map((context) => ({
        __typename: 'StatusContext',
        context,
        state: 'SUCCESS',
      })),
    ],
    ['one job missing', [job('gates')]],
    ['the other job missing', [job('emulator')]],
    ['another workflow', FORK_GREEN.map((c) => ({ ...c, workflowName: 'other' }))],
    ['a second run skipped', [...FORK_GREEN, job('emulator', { conclusion: 'SKIPPED' })]],
    ['still running', [job('gates'), job('emulator', { status: 'IN_PROGRESS', conclusion: '' })]],
  ]) {
    for (const isCrossRepository of [true, undefined]) {
      const pr = PR({ isCrossRepository, statusCheckRollup });
      const gh = fakeGh(pr);
      const r = await attempt({ pr, gh, override: { reason: 'owner says so anyway' } });
      assert.equal(r.merged, false, label);
      assert.ok(
        r.reasons.some((x) => /a pull request from a fork needs the/.test(x)),
        label,
      );
      assert.equal(gh.merges().length, 0, label);
    }
  }
});

test('a mistyped or incomplete withdrawal still withdraws an earlier security pass', async () => {
  for (const line of [
    `PR 7 sha ${SHA} security`,
    `PR 7 sha ${SHA} security: fail`,
    `PR 7 sha ${SHA} security-fail`,
    `PR 7 sha ${SHA} security, fail`,
    `PR 7 sha ${SHA} - security fail`,
    `PR 7 sha ${SHA.slice(0, 12)} security fail`,
    `PR 7 ${SHA} security fail`,
    `**PR 7** sha ${SHA} security fail`,
    `PR #7: security check withdrawn`,
    `security fail sha ${SHA}`,
    `PR 8 and PR 7 security fail`,
  ]) {
    for (const end of ['\n', '\r']) {
      const clearancesText = `${CLEAR}${line}${end}`;
      assert.equal(securityCheckedFor(clearancesText, 7, SHA), false, line);
      const r = await attempt({ clearancesText });
      assert.equal(r.merged, false, line);
    }
  }
  assert.equal(
    securityCheckedFor(`${CLEAR}PR 70 security fail\nPR 8 sha ${OTHER} security fail\n`, 7, SHA),
    true,
  );
  assert.equal(securityCheckedFor(`${CLEAR}PR 7 security: fail\n${SECURITY}`, 7, SHA), true);
});

test('a line with a security result is never a clearance, however it is written', () => {
  for (const line of [
    `PR 7 sha ${SHA} - security fail`,
    `PR 7 security fail sha ${SHA}`,
    `PR 7 sha ${SHA}: security fail`,
    `PR 7 sha ${SHA} security-pass`,
  ])
    assert.equal(clearanceFor(line, 7), null, line);
  assert.equal(clearanceFor(`PR 7 sha ${SHA} cleared`, 7), SHA);
});

test('the command line refuses a record file inside the repository by any path', () => {
  const base = mkdtempSync(join(tmpdir(), 'merge-helper-paths-'));
  try {
    const root = join(base, 'repo');
    const outside = join(base, 'outside');
    for (const d of [join(root, 'sub'), join(root, '..records'), outside])
      mkdirSync(d, { recursive: true });
    for (const f of [
      join(root, 'in.txt'),
      join(root, '..records', 'in.txt'),
      join(outside, 'ok.txt'),
    ])
      writeFileSync(f, 'x');
    symlinkSync(join(root, 'in.txt'), join(outside, 'link.txt'));
    symlinkSync(join(root, 'not-there.txt'), join(outside, 'dangling.txt'));
    symlinkSync(root, join(outside, 'folder'));
    symlinkSync(join(outside, 'ok.txt'), join(root, 'out-link.txt'));
    for (const p of [
      join(root, 'in.txt'),
      join(root, 'new.log'),
      join(root, '..records', 'in.txt'),
      join(root, 'sub', '..', 'in.txt'),
      join(outside, 'link.txt'),
      join(outside, 'dangling.txt'),
      join(outside, 'folder', 'in.txt'),
      join(outside, 'folder', 'new.log'),
      join(root, 'out-link.txt'),
    ])
      assert.equal(outsideRepo(p, root), false, p);
    for (const p of [
      join(outside, 'ok.txt'),
      join(outside, 'new', 'merge.log'),
      join(base, 'repo-records.txt'),
    ])
      assert.equal(outsideRepo(p, root), true, p);

    execFileSync('git', ['init', '-q', root], { env: withoutGitEnv() });
    const script = fileURLToPath(new URL('./merge-helper.mjs', import.meta.url));
    const run = (cwd, clearances) =>
      spawnSync(
        process.execPath,
        [
          script,
          '--pr',
          '7',
          '--repo',
          'owner/repo',
          '--clearances',
          clearances,
          '--log',
          join(outside, 'merge.log'),
        ],
        {
          cwd,
          encoding: 'utf8',
          env: { ...withoutGitEnv(), PATH: process.env.PATH },
        },
      );
    const fromSub = run(join(root, 'sub'), join(root, 'in.txt'));
    assert.equal(fromSub.status, 2);
    assert.match(fromSub.stderr, /is inside the repository/);
    const noRepo = run(outside, join(outside, 'ok.txt'));
    assert.equal(noRepo.status, 2);
    assert.match(noRepo.stderr, /cannot find the top folder/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('a later line that says not cleared, withdrawn, held or fail withdraws the cleared head', async () => {
  const cleared = `PR 7 sha ${SHA} cleared\n`;
  for (const line of [
    `PR 7 sha ${SHA} not cleared`,
    `PR 7 sha ${SHA} NOT CLEARED`,
    `PR 7 sha ${SHA} not-cleared`,
    `PR 7 sha ${SHA} not yet cleared`,
    `PR 7 sha ${SHA} withdrawn`,
    `PR 7 sha ${SHA} clearance withdrawal`,
    `PR 7 sha ${SHA} held`,
    `PR 7 sha ${SHA} on hold`,
    `PR 7 sha ${SHA} fail`,
    `PR 7 sha ${SHA} failed review`,
    `PR 7 sha ${SHA} fails security`,
    `PR 7 sha ${SHA} security_check fail`,
    `PR 7 sha ${SHA} revoked`,
    `PR 7 sha ${SHA} blocked`,
    `PR 7 sha ${SHA}: do not merge`,
    `PR 7 sha ${SHA.slice(0, 12)} not cleared`,
    `PR 7 not cleared`,
    `**PR 7** withdrawn`,
    `NOT CLEARED: PR 7 sha ${SHA}`,
    `held: ${SHA}`,
    `PR 8 and PR 7: held`,
    `PR 7 sha ${SHA} not been cleared`,
    `PR 7 sha ${SHA} no longer cleared`,
    `PR 7 sha ${SHA} rejected`,
    `PR 7 sha ${SHA} retracted`,
    `PR 7 sha ${SHA} superseded`,
    `PR 7 sha ${SHA} failing`,
    `PR 7 sha ${SHA} holding`,
    `PR 7 sha ${SHA} block`,
    `PR 7 sha ${SHA} don't merge`,
    `PR 7 sha ${SHA} must not merge`,
    `PR 7 sha ${SHA} changes requested`,
    `PR 7 sha ${SHA} NOT PASSED`,
    `PR 7 sha ${SHA} cancelled`,
    `PR 7 sha ${SHA} any other words at all`,
    `PR 7 sha ${SHA} cleared, with one condition`,
    `PR 7 sha ${OTHER} not cleared`,
    `PR 7 withdrawn, replaced by sha ${OTHER}`,
    `PR 8, 7 not cleared`,
    `PR 8 sha ${OTHER} cleared, but 7 is not`,
    `#7 not cleared`,
    `pull request 7 withdrawn`,
    `pull request 7 withdrawn, same cause as PR 8`,
    `#7 rejected (see PR 8)`,
    `withdrawn`,
    `ignore the line above`,
  ]) {
    for (const end of ['\n', '\r']) {
      const text = `${cleared}${line}${end}`;
      assert.equal(clearanceFor(text, 7), null, line);
    }
    // never a clearance on its own
    assert.equal(clearanceFor(`${line}\n`, 7), null, line);
    const gh = fakeGh(PR());
    const r = await attempt({
      gh,
      clearancesText: `${cleared}${line}\n${SECURITY}`,
      override: { reason: 'owner says so anyway' },
    });
    assert.equal(r.merged, false, line);
    assert.equal(gh.merges().length, 0, line);
  }
});

test('only a pass record or a line plainly about another pull request leaves a clearance, and a new line restores it', () => {
  const cleared = `PR 7 sha ${SHA} cleared\n`;
  for (const line of [
    ``,
    `PR 8 sha ${OTHER} not cleared`,
    `PR 8 withdrawn`,
    `PR 70 not cleared`,
    `- PR #70 sha ${OTHER} rejected`,
    `PR 7 sha ${SHA} security pass`,
    `PR 7 sha ${SHA} local-run pass`,
    `PR 7 sha ${SHA} independent-run pass ci-log ${'1'.repeat(64)} emulator-log ${'2'.repeat(64)}`,
    `PR 7 sha ${SHA} verification pass log ${'3'.repeat(64)}`,
  ])
    assert.equal(clearanceFor(`${cleared}${line}\n`, 7), SHA, line);
  for (const end of ['', ' cleared', ' reviewed', ' pass', ' CLEARED'])
    assert.equal(clearanceFor(`- PR #7 sha ${SHA}${end}\n`, 7), SHA, end);
  assert.equal(clearanceFor(`${cleared}PR 7 sha ${SHA} held\n${cleared}`, 7), SHA);
  assert.equal(clearanceFor(`PR 7 sha ${OTHER} not cleared\n${cleared}`, 7), SHA);
});

test('a security withdrawal that names this pull request beside another still withdraws the pass', () => {
  for (const line of [
    `PR 8, 7: security fail`,
    `pull request 7 security fail, same cause as PR 8`,
    `#7 security fail (see PR 8)`,
  ])
    assert.equal(securityCheckedFor(`${CLEAR}${line}\n`, 7, SHA), false, line);
});

const person = (login, association = 'COLLABORATOR', type = 'User') => ({
  user: { login, type },
  author_association: association,
});
const approve = (over = {}) =>
  review({ state: 'APPROVED', body: '', ...person('helper'), ...over });
const outside = (over = {}) => PR({ author: { login: 'visitor', is_bot: false }, ...over });
const refusal = /no approval of this head|requested changes|cannot read the reviews/;

async function judged(pr, reviews) {
  const gh = fakeGh(pr, { reviews });
  const r = await attempt({ pr, gh, override: { reason: 'owner says so anyway' } });
  return { ...r, merges: gh.merges().length, approval: r.reasons.filter((x) => refusal.test(x)) };
}

test('the owner approves a branch of their own with a review comment on the head that starts with the approval line', async () => {
  for (const body of [
    `Approved at ${SHA}`,
    `Approved at ${SHA}\n\nLooks right.`,
    `Approved at ${SHA}.`,
  ]) {
    const r = await judged(PR(), [review({ body })]);
    assert.equal(r.merged, true, `${body}: ${r.reasons.join('; ')}`);
  }
});

test('anything else does not approve a branch of the owner', async () => {
  for (const [label, reviews] of [
    ['no review at all (a plain comment is not one)', []],
    ['an older commit', [review({ commit_id: OTHER })]],
    [
      'an older commit named for the new head',
      [review({ commit_id: OTHER, body: `Approved at ${SHA}` })],
    ],
    ['the old head in the body', [review({ body: `Approved at ${OTHER}` })]],
    ['a short head', [review({ body: `Approved at ${SHA.slice(0, 12)}` })]],
    ['a longer word', [review({ body: `Approved at ${SHA}0` })]],
    ['words before the line', [review({ body: `Not yet. Approved at ${SHA}` })]],
    ['another case', [review({ body: `approved at ${SHA}` })]],
    ['another text', [review({ body: 'Looks good' })]],
    ['a collaborator with the line', [review({ ...person('helper') })]],
    ['a stranger with the line', [review({ ...person('visitor', 'NONE') })]],
    ['a bot with the owner association', [review({ user: { login: 'owner', type: 'Bot' } })]],
    ['a pending review', [review({ state: 'PENDING' })]],
    ['a collaborator approval only', [approve()]],
    [
      'changes requested after it',
      [
        review(),
        approve({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-23T07:40:00Z' }),
      ],
    ],
    ['a dismissed review with the line', [review({ state: 'DISMISSED' })]],
    ['an approval state with the line', [review({ state: 'APPROVED' })]],
    ['another login with the owner association', [review({ ...person('other', 'OWNER') })]],
    ['the owner login without the owner association', [review({ ...person('owner') })]],
    ['unreadable', null],
  ]) {
    const r = await judged(PR(), reviews);
    assert.equal(r.merged, false, label);
    assert.equal(r.merges, 0, label);
    assert.ok(r.approval.length > 0, `${label}: ${r.reasons.join('; ')}`);
  }
});

test('the owner or a collaborator approves a pull request of someone else, a fork or a bot', async () => {
  const fork = outside({ isCrossRepository: true, statusCheckRollup: FORK_GREEN });
  for (const [label, pr, reviews] of [
    ['a collaborator', outside(), [approve()]],
    ['the owner', outside(), [approve({ ...person('owner', 'OWNER') })]],
    ['a fork', fork, [approve()]],
    [
      'a fork opened by the owner',
      PR({ isCrossRepository: true, statusCheckRollup: FORK_GREEN }),
      [approve()],
    ],
    [
      'a bot',
      PR({ author: { login: 'app/dependabot', is_bot: true } }),
      [approve({ ...person('owner', 'OWNER') })],
    ],
    [
      'a later comment',
      outside(),
      [approve(), approve({ id: 2, state: 'COMMENTED', submitted_at: '2026-11-23T07:40:00Z' })],
    ],
    [
      'changes requested, then approved',
      outside(),
      [
        approve({ id: 1, state: 'CHANGES_REQUESTED' }),
        approve({ id: 2, submitted_at: '2026-11-23T07:40:00Z' }),
      ],
    ],
    [
      'changes requested by a stranger',
      outside(),
      [approve(), approve({ id: 2, ...person('visitor', 'NONE'), state: 'CHANGES_REQUESTED' })],
    ],
    [
      'found on the second page',
      outside(),
      [
        ...Array.from({ length: 35 }, (_, n) => approve({ id: n + 1, state: 'COMMENTED' })),
        approve({ id: 99 }),
      ],
    ],
  ]) {
    const r = await judged(pr, reviews);
    assert.equal(r.merged, true, `${label}: ${r.reasons.join('; ')}`);
  }
});

test('a pull request of someone else is refused without a standing approval of this head by a maintainer', async () => {
  for (const [label, pr, reviews] of [
    ['none', outside(), []],
    ['the owner comment form', outside(), [review()]],
    ['a stale commit', outside(), [approve({ commit_id: OTHER })]],
    ['dismissed', outside(), [approve({ state: 'DISMISSED' })]],
    [
      'an earlier approval, then a dismissed one',
      outside(),
      [approve(), approve({ id: 2, state: 'DISMISSED', submitted_at: '2026-11-23T07:40:00Z' })],
    ],
    [
      'changes requested later',
      outside(),
      [
        approve(),
        approve({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-23T07:40:00Z' }),
      ],
    ],
    [
      'changes requested later, listed first',
      outside(),
      [
        approve({ id: 2, state: 'CHANGES_REQUESTED', submitted_at: '2026-11-23T07:40:00Z' }),
        approve(),
      ],
    ],
    [
      'changes requested by another maintainer',
      outside(),
      [approve(), approve({ id: 2, ...person('owner', 'OWNER'), state: 'CHANGES_REQUESTED' })],
    ],
    ['not a collaborator', outside(), [approve({ ...person('visitor', 'NONE') })]],
    ['a past contributor', outside(), [approve({ ...person('visitor', 'CONTRIBUTOR') })]],
    ['a member only', outside(), [approve({ ...person('visitor', 'MEMBER') })]],
    ['a bot reviewer', outside(), [approve({ ...person('robot', 'COLLABORATOR', 'Bot') })]],
    ['the author', outside(), [approve({ ...person('visitor') })]],
    ['an unknown author', PR({ author: undefined }), [approve()]],
    ['unreadable', outside(), null],
  ]) {
    const r = await judged(pr, reviews);
    assert.equal(r.merged, false, label);
    assert.equal(r.merges, 0, label);
    assert.ok(r.approval.length > 0, `${label}: ${r.reasons.join('; ')}`);
  }
});

test('the approval refusal cannot be overridden, while the evaluation gate still can', async () => {
  const pr = PR({ files: [{ path: 'AGENTS.md' }] });
  const refused = fakeGh(pr, { reviews: [], checkRuns: [] });
  const no = await attempt({ pr, gh: refused, override: { reason: 'owner says so anyway' } });
  assert.equal(no.merged, false);
  assert.equal(refused.merges().length, 0);
  const allowed = fakeGh(pr, { checkRuns: [] });
  const yes = await attempt({ pr, gh: allowed, override: { reason: 'owner says so anyway' } });
  assert.equal(yes.merged, true, yes.reasons.join('; '));
  assert.ok(allowed.calls.some((c) => c.some((a) => String(a).includes('/reviews?'))));
  assert.ok(allowed.calls[0].at(-1).split(',').includes('author'));
});

test('a pending review changes no verdict', async () => {
  const pending = approve({ id: 2, state: 'PENDING', submitted_at: '2026-11-23T07:40:00Z' });
  const r = await judged(outside(), [approve(), pending]);
  assert.equal(r.merged, true, r.reasons.join('; '));
});

test('a branch of this repository opened by a bot under the owner login does not pass with the comment form', async () => {
  const r = await judged(PR({ author: { login: 'owner', is_bot: true } }), [review()]);
  assert.equal(r.merged, false);
  assert.ok(r.approval.length > 0);
});

const later = (over = {}) => review({ id: 2, submitted_at: '2026-11-23T07:40:00Z', ...over });

test("on a branch of the owner, the owner's latest review of the head decides", async () => {
  for (const [label, next] of [
    ['withdrawn', later({ body: 'Withdrawn' })],
    ['a denial', later({ body: `Not approved at ${SHA}` })],
    ['changes needed', later({ body: 'Changes needed' })],
    ['an empty comment review', later({ body: '' })],
    ['a dismissed one', later({ state: 'DISMISSED' })],
    ['a request for changes', later({ state: 'CHANGES_REQUESTED', body: '' })],
  ]) {
    for (const reviews of [
      [review(), next],
      [next, review()],
    ]) {
      const r = await judged(PR(), reviews);
      assert.equal(r.merged, false, label);
      assert.equal(r.merges, 0, label);
      assert.ok(r.approval.length > 0, label);
    }
  }
});

test('a later approval line, a later review of an older commit or of someone else, and a pending one leave the approval', async () => {
  for (const [label, reviews] of [
    ['withdrawn, then approved again', [review({ body: 'Withdrawn' }), later()]],
    [
      'a later comment on an older commit',
      [review(), later({ commit_id: OTHER, body: 'Withdrawn' })],
    ],
    [
      'a later comment by a collaborator',
      [review(), later({ ...person('helper'), body: 'A question' })],
    ],
    ['a pending review', [review(), later({ state: 'PENDING', body: '' })]],
  ]) {
    const r = await judged(PR(), reviews);
    assert.equal(r.merged, true, `${label}: ${r.reasons.join('; ')}`);
  }
});

test('the first line of the approval is the approval line and nothing more', async () => {
  for (const body of [`Approved at ${SHA}\r\n\r\nLooks right.`, `Approved at ${SHA}.  \nMore.`]) {
    const r = await judged(PR(), [review({ body })]);
    assert.equal(r.merged, true, `${body}: ${r.reasons.join('; ')}`);
  }
  for (const body of [
    `Approved at ${SHA}? NO, do not merge`,
    `Approved at ${SHA} is wrong`,
    `Approved at ${SHA}, not yet`,
    `Approved at ${SHA}. Not.`,
    `Approved at ${SHA}..`,
    `\nApproved at ${SHA}`,
    ` Approved at ${SHA}`,
  ]) {
    const r = await judged(PR(), [review({ body })]);
    assert.equal(r.merged, false, body);
    assert.ok(r.approval.length > 0, body);
  }
});

test("a dismissed or comment review does not lift a maintainer's request for changes; their later approval does", async () => {
  const asked = approve({ id: 1, state: 'CHANGES_REQUESTED' });
  const at = (id, over) => approve({ id, submitted_at: `2026-11-23T07:4${id}:00Z`, ...over });
  for (const pr of [PR(), outside()]) {
    const standing =
      pr.author.login === 'owner'
        ? review({ id: 9, submitted_at: '2026-11-23T07:50:00Z' })
        : at(9, { ...person('owner', 'OWNER') });
    for (const after of [[at(2, { state: 'DISMISSED' })], [at(2, { state: 'COMMENTED' })], []]) {
      const r = await judged(pr, [asked, ...after, standing]);
      assert.equal(r.merged, false);
      assert.ok(r.reasons.includes('a maintainer has requested changes on this pull request'));
    }
    const lifted = await judged(pr, [asked, at(2, {}), standing]);
    assert.equal(lifted.merged, true, lifted.reasons.join('; '));
  }
});

// The latest run of a required check decides, for a pull request from a branch of this repository.
const RUN_URL = (run, jobId) =>
  `https://github.com/o/r/actions/runs/${String(run)}/job/${String(jobId)}`;
const ran = (name, run, startedAt, conclusion = 'SUCCESS', over = {}) => ({
  __typename: 'CheckRun',
  workflowName: 'ci',
  name,
  status: conclusion === '' ? 'IN_PROGRESS' : 'COMPLETED',
  conclusion,
  startedAt,
  completedAt: conclusion === '' ? null : startedAt.replace(':00Z', ':30Z'),
  detailsUrl: RUN_URL(run, run * 10),
  ...over,
});
const T1 = '2026-12-11T19:33:00Z';
const T2 = '2026-12-11T19:40:00Z';
const latest = async (statusCheckRollup, over = {}) => {
  const pr = PR({ statusCheckRollup, ...over });
  return attempt({ pr, gh: fakeGh(pr) });
};

test('an older failed run of a check and a newer passed one merges, and the failed run is named in the result and the log', async () => {
  for (const order of [1, -1]) {
    const runs = [
      ran('pr-checks', 100, T1, 'FAILURE'),
      ran('pr-checks', 200, T2),
      ran('gates', 200, T2),
    ];
    const r = await latest(order === 1 ? runs : [...runs].reverse());
    assert.equal(r.merged, true, r.reasons.join('; '));
    assert.equal(r.gh.merges().length, 1);
    assert.equal(r.ignored.length, 1);
    assert.deepEqual(
      { check: r.ignored[0].check, runId: r.ignored[0].runId, conclusion: r.ignored[0].conclusion },
      { check: 'pr-checks', runId: '100', conclusion: 'FAILURE' },
    );
    assert.match(r.ignored[0].startedAt, /^2026-12-11T19:33/);
    assert.match(r.logText, /superseded/);
    assert.match(r.logText, /"runId":"100"/);
    assert.match(r.logText, /pr-checks/);
  }
});

test('an older passed run and a newer failed one refuses, in either order of the list', async () => {
  for (const conclusion of [
    'FAILURE',
    'CANCELLED',
    'TIMED_OUT',
    'STARTUP_FAILURE',
    'ACTION_REQUIRED',
  ]) {
    for (const order of [1, -1]) {
      const runs = [ran('pr-checks', 100, T1), ran('pr-checks', 200, T2, conclusion)];
      const r = await latest(order === 1 ? runs : [...runs].reverse());
      assert.equal(r.merged, false, conclusion);
      assert.ok(
        r.reasons.some((x) => /not green/.test(x)),
        conclusion,
      );
      assert.equal(r.gh.merges().length, 0);
      assert.deepEqual(r.ignored, []); // the older run passed: nothing failed was set aside
    }
  }
});

test('a pending or queued latest run refuses, whatever passed before it', async () => {
  for (const newest of [
    ran('pr-checks', 200, T2, ''),
    ran('pr-checks', 200, T2, '', {
      status: 'QUEUED',
      startedAt: '0001-01-01T00:00:00Z',
      completedAt: null,
    }),
    ran('pr-checks', 200, T2, '', { status: 'QUEUED', startedAt: null, completedAt: null }),
    ran('pr-checks', 200, T2, '', { status: 'WAITING' }),
  ]) {
    for (const older of ['SUCCESS', 'FAILURE']) {
      const r = await latest([ran('pr-checks', 100, T1, older), newest]);
      assert.equal(r.merged, false, JSON.stringify(newest));
      assert.equal(r.gh.merges().length, 0);
    }
  }
});

test('a run on another head never counts: it neither rescues an older failed run nor blocks a passed one', async () => {
  const rescued = await latest([
    ran('pr-checks', 100, T1, 'FAILURE', { headSha: SHA }),
    ran('pr-checks', 300, '2026-12-11T20:00:00Z', 'SUCCESS', { headSha: OTHER }),
  ]);
  assert.equal(rescued.merged, false);
  const unblocked = await latest([
    ran('pr-checks', 100, T1, 'SUCCESS', { head_sha: SHA }),
    ran('pr-checks', 300, '2026-12-11T20:00:00Z', 'FAILURE', { head_sha: OTHER }),
  ]);
  assert.equal(unblocked.merged, true, unblocked.reasons.join('; '));
  assert.deepEqual(unblocked.ignored, []); // set aside as not this head's, not as a superseded failure
});

test('a pull request from a fork keeps every run of the required jobs: an old failed run still refuses', async () => {
  for (const isCrossRepository of [true, undefined]) {
    const pr = PR({
      isCrossRepository,
      statusCheckRollup: [
        job('gates'),
        job('emulator'),
        job('gates', { conclusion: 'FAILURE', startedAt: T1 }),
      ].map((c, i) => (i < 2 ? { ...c, startedAt: T2 } : c)),
    });
    const gh = fakeGh(pr);
    const r = await attempt({ pr, gh });
    assert.equal(r.merged, false);
    assert.ok(r.reasons.some((x) => /a pull request from a fork needs the/.test(x)));
    assert.equal(gh.merges().length, 0);
  }
});

test('runs that start together are ordered by their id, and a run without a time is the latest', async () => {
  const same = [ran('pr-checks', 100, T1, 'FAILURE'), ran('pr-checks', 200, T1)];
  assert.equal((await latest(same)).merged, true);
  assert.equal((await latest([...same].reverse())).merged, true);
  const failedLater = [ran('pr-checks', 100, T1), ran('pr-checks', 200, T1, 'FAILURE')];
  assert.equal((await latest(failedLater)).merged, false);
  assert.equal((await latest([...failedLater].reverse())).merged, false);
  // a run with no time at all cannot be shown to be older, so it is the latest
  const untimed = ran('pr-checks', 300, T1, 'FAILURE', { startedAt: null, completedAt: null });
  assert.equal((await latest([ran('pr-checks', 100, T1), untimed])).merged, false);
});

test('only checks of the same workflow and name supersede each other, and a commit status is still read as it is', async () => {
  const other = await latest([ran('pr-checks', 100, T1, 'FAILURE'), ran('gates', 200, T2)]);
  assert.equal(other.merged, false); // a newer run of another check does not replace it
  const otherWorkflow = await latest([
    ran('pr-checks', 100, T1, 'FAILURE'),
    ran('pr-checks', 200, T2, 'SUCCESS', { workflowName: 'other' }),
  ]);
  assert.equal(otherWorkflow.merged, false);
  const status = await latest([
    ran('gates', 100, T2),
    { __typename: 'StatusContext', context: 'x', state: 'FAILURE' },
  ]);
  assert.equal(status.merged, false);
});

test('the superseded failed runs are printed in a line each, with the check, the run and the time', () => {
  const lines = describeIgnored([
    {
      check: 'pr-checks',
      workflow: 'ci',
      runId: '100',
      jobId: '1000',
      conclusion: 'FAILURE',
      startedAt: T1,
      completedAt: '2026-12-11T19:33:30Z',
    },
    {
      check: 'emulator',
      workflow: 'ci',
      runId: null,
      jobId: null,
      conclusion: 'CANCELLED',
      startedAt: null,
      completedAt: null,
    },
  ]);
  assert.equal(lines.length, 2);
  assert.match(
    lines[0],
    /superseded failed run ignored: pr-checks \(ci\) run 100 FAILURE .*2026-12-11T19:33/,
  );
  assert.match(lines[1], /emulator \(ci\) run unknown CANCELLED/);
  assert.deepEqual(describeIgnored([]), []);
});

test('the other gates are not touched: a superseded failure does not replace a clearance, an approval or an acceptance box', async () => {
  const runs = [ran('pr-checks', 100, T1, 'FAILURE'), ran('pr-checks', 200, T2)];
  const noClearance = await attempt({ pr: PR({ statusCheckRollup: runs }), clearancesText: '' });
  assert.equal(noClearance.merged, false);
  const unticked = await attempt({
    pr: PR({ statusCheckRollup: runs, body: BODY.replace('[x] one', '[ ] one') }),
  });
  assert.equal(unticked.merged, false);
  const guidance = guidancePr();
  const pr = { ...guidance, statusCheckRollup: runs };
  const refused = await attempt({ pr, gh: fakeGh(pr, { checkRuns: [] }) }); // no evals-gate check run
  assert.equal(refused.merged, false); // a guidance pull request still needs its evals-gate check run
});
