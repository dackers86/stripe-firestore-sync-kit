import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  mergeIfCleared,
  clearanceFor,
  outsideRepo,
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
const CLEAR = `PR 7 sha ${SHA} reviewed\n`;
const CONFIG = JSON.stringify({ guidance_paths: ['AGENTS.md', 'okf/'] });
const PR = (over = {}) => ({
  number: 7,
  state: 'OPEN',
  isDraft: false,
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
function fakeGh(pr, { checkRuns = [RUN()], headTime = HEAD_TIME, message = 'feat: x\n' } = {}) {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    const path = args.find((a) => a.includes('/check-runs') || a.includes('/commits/')) ?? '';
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
// The trust inputs the helper reads: the guidance config from main through git, and the expected harness and baseline.
const mainFile = (path) => (path === GUIDANCE_CONFIG ? CONFIG : null);

async function attempt(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-helper-'));
  const log = join(dir, 'merge.log');
  const pr = over.pr ?? PR();
  const gh = over.gh ?? fakeGh(pr, over.ghOpts);
  try {
    const rest = { ...over };
    delete rest.pr;
    delete rest.ghOpts;
    const result = await mergeIfCleared({
      number: 7,
      repo: 'owner/repo',
      gh,
      appId: APP_ID,
      clearancesText: CLEAR,
      expected: { harness: HARNESS, baseline: BASELINE },
      mainFile,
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
  const seen = [];
  const reader = (path) => {
    seen.push(path);
    return path === GUIDANCE_CONFIG ? JSON.stringify({ guidance_paths: ['NOTES.md'] }) : null;
  };
  const r = await attempt({
    pr: PR({ files: [{ path: 'NOTES.md' }] }),
    mainFile: reader,
    ghOpts: { checkRuns: [] },
  });
  assert.equal(r.merged, false);
  assert.ok(seen.includes(GUIDANCE_CONFIG));
  assert.ok(
    r.reasons.some((x) => /evals-gate/.test(x)),
    r.reasons.join('; '),
  );
});

test('an unreadable guidance list on main refuses, so nothing is waved through', async () => {
  const r = await attempt({ mainFile: () => null });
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
