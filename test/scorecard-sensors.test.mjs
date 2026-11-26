import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  LIST_LIMIT,
  oldestAge,
  parseAudit,
  parseLicenceFailures,
  parseViolations,
  readSensors,
} from '../scripts/scorecard-sensors.mjs';

const NOW = Date.parse('2026-11-23T12:00:00Z');
const day = (n) => new Date(NOW - n * 86_400_000).toISOString();
const COVERAGE = JSON.stringify({
  total: {
    statements: { pct: 98.9 },
    branches: { pct: 91.2 },
    functions: { pct: 99 },
    lines: { pct: 99.5 },
  },
});
const JUNIT =
  '<testsuites tests="100" failures="2" errors="1"><testsuite name="a" skipped="3"></testsuite></testsuites>';

describe('parseViolations and parseLicenceFailures', () => {
  it('read the last count of a check, and give undefined when the output has none', () => {
    expect(parseViolations('commits: [x] a\ncommits: 3 violation(s)\n')).toBe(3);
    expect(parseViolations('hygiene: 0 violation(s)')).toBe(0);
    expect(parseViolations('hygiene: 2 violation(s)\nhygiene: 5 violation(s)')).toBe(5);
    for (const none of ['', 'fatal: bad revision', undefined, null])
      expect(parseViolations(none)).toBeUndefined();
    expect(
      parseLicenceFailures(
        'licence:check: 890 packages, 0 runtime dependencies, 2 failure(s), 7 exception(s)',
      ),
    ).toBe(2);
    expect(parseLicenceFailures('nothing')).toBeUndefined();
  });
});

describe('parseAudit', () => {
  it('reads the total of vulnerabilities, and gives undefined for anything that is not an audit report', () => {
    expect(parseAudit(JSON.stringify({ metadata: { vulnerabilities: { total: 0 } } }))).toBe(0);
    expect(parseAudit(JSON.stringify({ metadata: { vulnerabilities: { total: 4 } } }))).toBe(4);
    for (const bad of [
      '',
      'not json',
      '{}',
      '[]',
      JSON.stringify({ error: { code: 'ENOTFOUND' } }),
      JSON.stringify({ metadata: { vulnerabilities: { total: -1 } } }),
      JSON.stringify({ metadata: { vulnerabilities: { total: 'x' } } }),
      JSON.stringify({ error: {}, metadata: { vulnerabilities: { total: 0 } } }),
    ]) {
      expect(parseAudit(bad), bad).toBeUndefined();
    }
  });
});

describe('oldestAge', () => {
  it('gives the age in whole days of the oldest item with its number, and 0 days when none is open', () => {
    const list = JSON.stringify([
      { number: 7, createdAt: day(3) },
      { number: 2, createdAt: day(40.5) },
      { number: 9, createdAt: day(0.2) },
    ]);
    expect(oldestAge(list, NOW)).toEqual({ days: 40, note: '#2', count: 3 });
    expect(oldestAge('[]', NOW)).toEqual({ days: 0, note: 'none open', count: 0 });
  });

  it('gives undefined for an answer that is not a list of items with a number and a date, and never a negative age', () => {
    for (const bad of [
      '',
      'x',
      '{}',
      '[{"number":1}]',
      '[{"number":"1","createdAt":"2026-11-01T00:00:00Z"}]',
      '[{"number":1,"createdAt":"yesterday"}]',
    ]) {
      expect(oldestAge(bad, NOW), bad).toBeUndefined();
    }
    expect(oldestAge(JSON.stringify([{ number: 1, createdAt: day(-2) }]), NOW).days).toBe(0); // a date in the future is age 0
  });
});

/** A fake `run`: answers by command, records every call. */
function fakeRun(answers = {}) {
  const calls = [];
  const run = async (file, args) => {
    const key = `${file} ${args.join(' ')}`;
    calls.push(key);
    const hit = Object.entries(answers).find(([pattern]) => key.startsWith(pattern));
    if (hit === undefined) return { code: 0, output: '' };
    if (hit[1] instanceof Error) throw hit[1];
    return hit[1];
  };
  return { run, calls };
}
const files = (map) => (path) => {
  if (!(path in map)) throw new Error('ENOENT');
  return map[path];
};
const GOOD = {
  'node scripts/standards-check.mjs commits': { code: 0, output: 'commits: 0 violation(s)' },
  'node scripts/standards-check.mjs hygiene': { code: 0, output: 'hygiene: 2 violation(s)' },
  'node scripts/check-licences.mjs': {
    code: 0,
    output: 'licence:check: 9 packages, 0 failure(s), 1 exception(s)',
  },
  'node scripts/audit.mjs': {
    code: 0,
    output: JSON.stringify({ metadata: { vulnerabilities: { total: 0 } } }),
  },
  'gh issue list': { code: 0, output: JSON.stringify([{ number: 12, createdAt: day(50) }]) },
  'gh pr list': { code: 0, output: '[]' },
};
const read = (
  over = {},
  readFiles = { 'coverage/junit.xml': JUNIT, 'coverage/coverage-summary.json': COVERAGE },
  options = {},
) => {
  const f = fakeRun({ ...GOOD, ...over });
  return readSensors({ run: f.run, readText: files(readFiles), now: NOW, ...options }).then(
    (readings) => ({ readings, calls: f.calls }),
  );
};

describe('readSensors', () => {
  it('reads every dimension from its source', async () => {
    const { readings } = await read();
    expect(readings).toEqual({
      tests: { ok: true, value: 3 }, // failures and errors
      coverage: { ok: true, value: 91.2, note: 'branches' }, // the lowest of the four
      commits: { ok: true, value: 0 },
      hygiene: { ok: true, value: 2 },
      licences: { ok: true, value: 0 },
      audit: { ok: true, value: 0 },
      issues: { ok: true, value: 50, note: '#12' },
      prs: { ok: true, value: 0, note: 'none open' },
    });
  });

  it('runs the checks of the repository, the audit of what the package ships, and gh for open issues and pull requests, and nothing else', async () => {
    const { calls } = await read();
    expect(calls).toEqual([
      'node scripts/standards-check.mjs commits origin/main..HEAD',
      'node scripts/standards-check.mjs hygiene .',
      'node scripts/check-licences.mjs',
      'node scripts/audit.mjs --omit=dev --json',
      'gh issue list --state open --limit 500 --json number,createdAt',
      'gh pr list --state open --limit 500 --json number,createdAt',
    ]);
  });

  it('gives unknown with a reason, never a value, for a missing or broken file', async () => {
    const { readings } = await read({}, {});
    expect(readings.tests).toEqual({
      ok: false,
      reason: 'no test results: run npm run test:coverage first',
    });
    expect(readings.coverage).toEqual({
      ok: false,
      reason: 'no coverage summary: run npm run test:coverage first',
    });
    const broken = await read(
      {},
      { 'coverage/junit.xml': 'junk', 'coverage/coverage-summary.json': '{}' },
    );
    expect(broken.readings.tests.ok).toBe(false);
    expect(broken.readings.tests.reason).toContain('JUnit');
    expect(broken.readings.coverage.ok).toBe(false);
    expect(broken.readings.coverage.reason).toContain('coverage summary');
    for (const key of ['tests', 'coverage'])
      expect(broken.readings[key]).not.toHaveProperty('value');
  });

  it('gives unknown for a check that gave no count, and for a command that could not be started, one at a time', async () => {
    const { readings } = await read({
      'node scripts/standards-check.mjs commits': {
        code: 2,
        output: 'fatal: bad revision origin/main..HEAD',
      },
      'node scripts/standards-check.mjs hygiene': new Error('spawn failed'),
      'node scripts/check-licences.mjs': { code: 1, output: 'Error: no node_modules' },
    });
    expect(readings.commits).toEqual({
      ok: false,
      reason: 'the commit check gave no count (is origin/main fetched?)',
    });
    expect(readings.hygiene).toEqual({ ok: false, reason: 'the command could not be started' });
    expect(readings.licences.ok).toBe(false);
    expect(readings.tests.ok).toBe(true); // the others are still read
  });

  it('gives unknown for the audit when the network is down, and for gh when it is not signed in or fails', async () => {
    const { readings } = await read({
      'node scripts/audit.mjs': {
        code: 1,
        output: JSON.stringify({ error: { code: 'ENOTFOUND' } }),
      },
      'gh issue list': { code: 1, output: 'gh: not signed in' },
      'gh pr list': new Error('not installed'),
    });
    expect(readings.audit).toEqual({
      ok: false,
      reason: 'npm audit gave no report (is the network up?)',
    });
    expect(readings.issues).toEqual({ ok: false, reason: 'gh gave no list (signed in?)' });
    expect(readings.prs).toEqual({ ok: false, reason: 'gh could not be started' });
  });

  it('does not start the audit or gh with --offline, and says so', async () => {
    const { readings, calls } = await read(
      {},
      { 'coverage/junit.xml': JUNIT, 'coverage/coverage-summary.json': COVERAGE },
      { offline: true },
    );
    expect(calls.some((c) => c.startsWith('npm') || c.startsWith('gh'))).toBe(false);
    for (const id of ['audit', 'issues', 'prs'])
      expect(readings[id]).toEqual({ ok: false, reason: 'skipped (--offline)' });
    expect(readings.commits.ok).toBe(true);
  });

  it('never writes: the module has no call that writes a file or a folder', () => {
    const text = readFileSync(new URL('../scripts/scorecard-sensors.mjs', import.meta.url), 'utf8');
    expect(text).not.toMatch(/writeFile|appendFile|mkdir|createWriteStream|rmSync|unlink|rename\(/);
  });
});

describe('a full list', () => {
  const items = (n) =>
    JSON.stringify(
      Array.from({ length: n }, (_, i) => ({ number: i + 1, createdAt: day(i % 90) })),
    );

  it('asks gh for exactly LIST_LIMIT items, and counts what it gets', async () => {
    expect(LIST_LIMIT).toBe(500);
    expect(oldestAge(items(LIST_LIMIT), NOW).count).toBe(LIST_LIMIT);
    const { calls } = await read();
    expect(calls.filter((c) => c.startsWith('gh'))).toEqual([
      `gh issue list --state open --limit ${String(LIST_LIMIT)} --json number,createdAt`,
      `gh pr list --state open --limit ${String(LIST_LIMIT)} --json number,createdAt`,
    ]);
  });

  it('is unknown, with the reason, because the oldest open item may be beyond the limit: gh lists the newest first', async () => {
    const { readings } = await read({
      'gh issue list': { code: 0, output: items(LIST_LIMIT) },
      'gh pr list': { code: 0, output: items(LIST_LIMIT + 3) },
    });
    expect(readings.issues).toEqual({
      ok: false,
      reason: 'the list is full (500 open): the oldest open issue is not known',
    });
    expect(readings.prs).toEqual({
      ok: false,
      reason: 'the list is full (500 open): the oldest open pr is not known',
    });
    expect(readings.issues).not.toHaveProperty('value');
  });

  it('is read as before one item below the limit', async () => {
    const { readings } = await read({
      'gh issue list': { code: 0, output: items(LIST_LIMIT - 1) },
    });
    expect(readings.issues.ok).toBe(true);
    expect(readings.issues.value).toBeGreaterThanOrEqual(0);
    expect(readings.issues.note).toMatch(/^#\d+$/);
  });
});
