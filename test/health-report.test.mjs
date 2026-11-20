import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  END,
  START,
  TARGET,
  healthTable,
  parseCoverage,
  parseJunit,
  replaceSection,
} from '../scripts/health-report.mjs';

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
const README = `# Title\n\nIntro\n\n## Health\n\n${START}\nold table\n${END}\n\nMore text\n`;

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
    expect(() => parseJunit('<testsuites tests="5" failures="0" time="soon">')).toThrow(
      'no valid test counts',
    );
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

describe('replaceSection', () => {
  it('replaces only what is between the markers, and a second run changes nothing', () => {
    const once = replaceSection(README, 'NEW TABLE');
    expect(once).toBe(
      `# Title\n\nIntro\n\n## Health\n\n${START}\n\nNEW TABLE\n${END}\n\nMore text\n`,
    );
    expect(replaceSection(once, 'NEW TABLE')).toBe(once);
  });

  it('refuses a README with a missing, repeated or reversed marker', () => {
    expect(() => replaceSection('no markers', 'x')).toThrow('once each');
    expect(() => replaceSection(`${START}\n`, 'x')).toThrow('once each');
    expect(() => replaceSection(`${START}${START}${END}`, 'x')).toThrow('once each');
    expect(() => replaceSection(`${END}\n${START}`, 'x')).toThrow('comes after');
  });
});
