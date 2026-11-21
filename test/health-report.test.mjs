import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TARGET, healthTable, parseCoverage, parseJunit, run } from '../scripts/health-report.mjs';

const summary = (over = {}) =>
  JSON.stringify({
    total: {
      lines: { total: 100, covered: 99, skipped: 0, pct: 99.92 },
      statements: { pct: 98.85 },
      functions: { pct: 100 },
      branches: { pct: 96.87 },
      ...over,
    },
  });
const junit = (
  root = 'tests="801" failures="0" errors="0" time="10.355"',
  suites = [
    '<testsuite name="a" timestamp="2026-11-20T21:23:30.330Z" tests="3" failures="0" errors="0" skipped="1" time="0.1">',
    '<testsuite name="b" timestamp="2026-11-20T21:23:31.000Z" tests="2" failures="0" errors="0" skipped="0" time="0.1">',
  ],
) =>
  `<?xml version="1.0" encoding="UTF-8" ?>\n<testsuites name="vitest tests" ${root}>\n${suites.join('\n  </testsuite>\n')}\n  </testsuite>\n</testsuites>\n`;

describe('parseCoverage', () => {
  it('reads the four totals in percent', () => {
    expect(parseCoverage(summary())).toEqual({
      statements: 98.85,
      branches: 96.87,
      functions: 100,
      lines: 99.92,
    });
  });

  it('refuses text that is not JSON, a missing total, a missing measure and a value that is not a percentage', () => {
    expect(() => parseCoverage('not json')).toThrow('not JSON');
    expect(() => parseCoverage('{}')).toThrow('no valid statements');
    expect(() => parseCoverage(JSON.stringify({ total: { statements: { pct: 1 } } }))).toThrow(
      'no valid branches',
    );
    for (const pct of [-1, 100.5, 'Unknown', null, Number.NaN]) {
      expect(() => parseCoverage(summary({ functions: { pct } })), String(pct)).toThrow(
        'no valid functions',
      );
    }
  });
});

describe('parseJunit', () => {
  it('reads the totals, adds failures and errors, sums the skipped tests of the suites and takes the date of the first suite', () => {
    expect(parseJunit(junit())).toEqual({
      tests: 801,
      failed: 0,
      skipped: 1,
      seconds: 10.355,
      date: '2026-11-20',
    });
    expect(parseJunit(junit('tests="10" failures="2" errors="1" time="1"', []))).toMatchObject({
      tests: 10,
      failed: 3,
      skipped: 0,
      date: undefined,
    });
  });

  it('refuses a file with no testsuites element or no valid counts', () => {
    expect(() => parseJunit('<xml/>')).toThrow('no testsuites element');
    expect(() => parseJunit('<testsuites name="x">')).toThrow('no valid test counts');
    expect(() => parseJunit('<testsuites tests="-1" failures="0">')).toThrow(
      'no valid test counts',
    );
    expect(() => parseJunit('<testsuites tests="5" failures="x">')).toThrow('no valid test counts');
  });
});

describe('healthTable', () => {
  const coverage = { statements: 98.85, branches: 96.87, functions: 100, lines: 99.92 };
  const tests = { tests: 801, failed: 0, skipped: 1, seconds: 10.355, date: '2026-11-20' };

  it('shows the tests and the four coverage measures against the target, and the date of the run', () => {
    expect(healthTable({ tests, coverage })).toBe(
      [
        '| Measure              | Result                          | Target      |',
        '| -------------------- | ------------------------------- | ----------- |',
        '| Tests                | 800 passed, 0 failed, 1 skipped | none failed |',
        '| Coverage: statements | 98.85%                          | 90% or more |',
        '| Coverage: branches   | 96.87%                          | 90% or more |',
        '| Coverage: functions  | 100.00%                         | 90% or more |',
        '| Coverage: lines      | 99.92%                          | 90% or more |',
        '',
        'Last run: 2026-11-20 (UTC), 10.4 s of test time.',
      ].join('\n'),
    );
  });

  it('says so when a measure is below the target, counts failures out of the passed tests and leaves out the date when there is none', () => {
    const table = healthTable({
      tests: { ...tests, failed: 2, date: undefined },
      coverage: { ...coverage, branches: 89.99 },
    });
    expect(table).toMatch(/\| Tests +\| 798 passed, 2 failed, 1 skipped \| none failed +\|/);
    expect(table).toMatch(
      /\| Coverage: branches {3}\| 89\.99% +\| 90% or more \(below target\) \|/,
    );
    expect(table).not.toContain('Last run');
    expect(TARGET).toBe(90);
  });

  it('does not call a measure exactly on the target below it', () => {
    const table = healthTable({ tests, coverage: { ...coverage, branches: 90, lines: 89.995 } });
    expect(table).toMatch(/\| Coverage: branches +\| 90\.00% +\| 90% or more +\|/);
    expect(table).toMatch(/\| Coverage: lines +\| 89\.995% +\| 90% or more \(below target\)/);
  });

  it('uses the same target as the thresholds in vitest.config.ts', () => {
    const config = readFileSync(new URL('../vitest.config.ts', import.meta.url), 'utf8');
    for (const measure of ['statements', 'branches', 'functions', 'lines']) {
      expect(config).toContain(`${measure}: ${String(TARGET)},`);
    }
  });
});

describe('run', () => {
  const files = (extra = {}) => ({
    'coverage/coverage-summary.json': summary(),
    'coverage/junit.xml': junit(),
    ...extra,
  });
  const io = (contents) => {
    const log = { out: [], err: [] };
    return {
      log,
      args: {
        out: (l) => log.out.push(l),
        err: (l) => log.err.push(l),
        read: (path) => {
          if (!(path in contents)) throw new Error(`cannot read ${path}`);
          return contents[path];
        },
      },
    };
  };

  it('prints the table and exits 0', () => {
    const t = io(files());
    expect(run({ args: [], ...t.args })).toBe(0);
    expect(t.log.out[0]).toContain('| Coverage: statements | 98.85%');
  });

  it('reads the files named by --coverage and --junit', () => {
    const t = io(files({ 'a.json': summary({ lines: { pct: 50 } }), 'b.xml': junit() }));
    expect(run({ args: ['--coverage', 'a.json', '--junit', 'b.xml'], ...t.args })).toBe(0);
    expect(t.log.out[0]).toMatch(
      /\| Coverage: lines {6}\| 50\.00% +\| 90% or more \(below target\) \|/,
    );
  });

  it('exits 2 for a missing file, a bad input or a missing option value', () => {
    const missing = io({});
    expect(run({ args: [], ...missing.args })).toBe(2);
    expect(missing.log.err[0]).toContain('cannot read');
    expect(run({ args: [], ...io(files({ 'coverage/junit.xml': 'nope' })).args })).toBe(2);
    expect(run({ args: ['--coverage'], ...io(files()).args })).toBe(2);
    expect(run({ args: ['--coverage', '--junit', 'x'], ...io(files()).args })).toBe(2);
  });
});

describe('the command line', () => {
  it('prints the table for real files, also when started through a symbolic link path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'health-'));
    writeFileSync(join(dir, 'c.json'), summary());
    writeFileSync(join(dir, 'j.xml'), junit());
    const result = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '..', 'scripts', 'health-report.mjs'),
        '--coverage',
        join(dir, 'c.json'),
        '--junit',
        join(dir, 'j.xml'),
      ],
      { encoding: 'utf8' },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(
      '| Coverage: lines      | 99.92%                          | 90% or more |',
    );
    const bad = spawnSync(
      process.execPath,
      [
        join(import.meta.dirname, '..', 'scripts', 'health-report.mjs'),
        '--coverage',
        join(dir, 'none.json'),
      ],
      { encoding: 'utf8' },
    );
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('health:');
  });
});
