import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeIfCleared, clearanceFor, outsideRepo } from './merge-helper.mjs';

const SHA = 'a'.repeat(40);
const BASE = 'd'.repeat(40);
const OTHER = 'b'.repeat(40);
const HARNESS = 'e'.repeat(40);
const BASELINE = 'f'.repeat(40);
const APP_ID = 12345;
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

// Fake gh: serves the PR, the check runs of the head (one JSON object per line, as --jq '.check_runs[]' prints them, and only the first 30 unless
// --paginate is given), the head commit time and the merge commit; records every merge.
function fakeGh(pr, { checkRuns = [], headTime = HEAD_TIME, message = 'feat: x\n' } = {}) {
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

async function attempt(over = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'merge-helper-'));
  const log = join(dir, 'merge.log');
  const pr = over.pr ?? PR();
  const gh = over.gh ?? fakeGh(pr, over.ghOpts);
  try {
    const { pr: _ignored, ghOpts: _ignoredOpts, ...rest } = over;
    const result = await mergeIfCleared({
      number: 7,
      repo: 'owner/repo',
      gh,
      appId: APP_ID,
      clearancesText: CLEAR,
      expected: { harness: HARNESS, baseline: BASELINE },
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
      commits: [{ messageHeadline: 'feat: x', messageBody: 'Co-authored-by: Someone <a@b.c>' }],
    }),
  });
  assert.equal(r.merged, false);
  assert.equal(r.gh.merges().length, 0);
});

test('a merge commit with a co-author trailer is reported after the merge', async () => {
  const r = await attempt({ ghOpts: { message: 'feat: x\n\nCo-authored-by: Someone <a@b.c>\n' } });
  assert.equal(r.merged, true);
  assert.equal(r.trailerFound, true);
});

test('the clearance and verdict files must sit outside the repository', () => {
  assert.equal(outsideRepo('/repo/ops/x.md', '/repo'), false);
  assert.equal(outsideRepo('/elsewhere/x.md', '/repo'), true);
});
