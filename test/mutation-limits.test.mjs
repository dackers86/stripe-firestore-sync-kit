import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { summarise } from '../scripts/mutation-report.mjs';
import {
  compareLimits,
  folderOf,
  formatRows,
  loadLimits,
  parseArgs,
  run,
} from '../scripts/mutation-limits.mjs';

const fixture = JSON.parse(
  readFileSync(new URL('./fixtures/mutation/mutants.json', import.meta.url), 'utf8'),
);
/** A report with the given survivors (survived or no coverage) and some killed mutants for each file. */
const mutant = (status) => ({
  status,
  mutatorName: 'X',
  location: { start: { line: 1, column: 1 } },
});
const reportOf = (files) => ({
  files: Object.fromEntries(
    Object.entries(files).map(([file, [survived, noCoverage = 0, killed = 3]]) => [
      file,
      {
        mutants: [
          ...Array.from({ length: survived }, () => mutant('Survived')),
          ...Array.from({ length: noCoverage }, () => mutant('NoCoverage')),
          ...Array.from({ length: killed }, () => mutant('Killed')),
        ],
      },
    ]),
  ),
});
const limits = { 'src/webhook': 10, 'src/payments': 20, 'src/portal': 5 };
const row = (rows, folder) => rows.find((r) => r.folder === folder);

describe('folderOf', () => {
  it('is the first two parts of a path under src, and nothing for any other path', () => {
    expect(folderOf('src/webhook/handler.ts')).toBe('src/webhook');
    expect(folderOf('src/payment-sheet/a/b.ts')).toBe('src/payment-sheet');
    for (const odd of ['src/index.ts', 'test/x.ts', 'src', '', undefined, 5]) {
      expect(folderOf(odd), String(odd)).toBeUndefined();
    }
  });
});

describe('compareLimits', () => {
  it('flags a folder over its limit, and does not flag one that is equal to it or under it', () => {
    const rows = compareLimits(
      reportOf({
        'src/webhook/a.ts': [11], // 11 of 10
        'src/payments/a.ts': [20], // 20 of 20
        'src/portal/a.ts': [2, 1], // 3 of 5
      }),
      limits,
    );
    expect(row(rows, 'src/webhook')).toMatchObject({
      survivors: 11,
      limit: 10,
      status: 'over limit',
    });
    expect(row(rows, 'src/payments')).toMatchObject({
      survivors: 20,
      limit: 20,
      status: 'at the limit',
    });
    expect(row(rows, 'src/portal')).toMatchObject({
      survivors: 3,
      limit: 5,
      status: 'under the limit',
    });
  });

  it('counts the survivors of every file of a folder, survived and not covered together, and nothing else', () => {
    const rows = compareLimits(
      reportOf({
        'src/webhook/a.ts': [2, 1, 50],
        'src/webhook/b.ts': [3, 0, 0],
        'src/payments/a.ts': [0, 0, 9],
      }),
      limits,
    );
    expect(row(rows, 'src/webhook')).toMatchObject({ survivors: 6, files: 2 });
    expect(row(rows, 'src/payments')).toMatchObject({ survivors: 0, status: 'under the limit' });
  });

  it('says not in this report for a folder that the report has no file of, and never prints it as zero', () => {
    const rows = compareLimits(reportOf({ 'src/webhook/a.ts': [1] }), limits);
    const missing = row(rows, 'src/portal');
    expect(missing).toMatchObject({ survivors: null, status: 'not in this report' });
    expect(formatRows(rows).join('\n')).toMatch(/src\/portal .*not in this report/);
    expect(formatRows(rows).join('\n')).not.toMatch(/src\/portal .*\b0\b/);
  });

  it('lists a folder of the report that has no limit as having none, and keeps the order of the limits first', () => {
    const rows = compareLimits(
      reportOf({ 'src/webhook/a.ts': [1], 'src/extra/a.ts': [4] }),
      limits,
    );
    expect(rows.map((r) => r.folder)).toEqual([
      'src/webhook',
      'src/payments',
      'src/portal',
      'src/extra',
    ]);
    expect(row(rows, 'src/extra')).toMatchObject({ survivors: 4, limit: null, status: 'no limit' });
  });

  it('agrees with the summary of the mutation report on the number of survivors', () => {
    const grouped = {};
    for (const s of summarise(fixture).survivors) {
      const folder = folderOf(s.file) ?? 'other';
      grouped[folder] = (grouped[folder] ?? 0) + 1;
    }
    const rows = compareLimits(fixture, { 'src/webhook': 100, 'src/subscriptions': 100 });
    expect(row(rows, 'src/webhook').survivors).toBe(grouped['src/webhook'] ?? 0);
    expect(row(rows, 'src/subscriptions').survivors).toBe(grouped['src/subscriptions'] ?? 0);
  });
});

describe('loadLimits', () => {
  const ok = { rule: 'a rule that is written down', limits: { 'src/webhook': 130 } };

  it('reads the limits and the note of the rule, and refuses anything that is not a count for a folder of src', () => {
    expect(loadLimits(JSON.stringify(ok))).toEqual({ 'src/webhook': 130 });
    for (const bad of [
      '',
      'not json',
      '[]',
      JSON.stringify({ limits: { 'src/webhook': 1 } }), // no rule note
      JSON.stringify({ ...ok, limits: {} }),
      JSON.stringify({ ...ok, limits: { webhook: 1 } }),
      JSON.stringify({ ...ok, limits: { 'src/webhook/x': 1 } }),
      JSON.stringify({ ...ok, limits: { 'src/webhook': -1 } }),
      JSON.stringify({ ...ok, limits: { 'src/webhook': 1.5 } }),
      JSON.stringify({ ...ok, limits: { 'src/webhook': '130' } }),
    ]) {
      expect(() => loadLimits(bad), bad.slice(0, 50)).toThrow();
    }
  });
});

describe('run', () => {
  const files = (
    report,
    lim = { rule: 'a rule that is long enough to count', limits: limits },
  ) => ({
    readFile: async (path) => {
      if (path.endsWith('limits.json')) return typeof lim === 'string' ? lim : JSON.stringify(lim);
      return typeof report === 'string' ? report : JSON.stringify(report);
    },
  });
  const go = async (options, deps) => {
    const lines = [];
    const code = await run(options, { ...deps, log: (l) => lines.push(l) });
    return { code, text: lines.join('\n') };
  };
  const base = { report: 'reports/mutation/mutation.json', limits: 'mutation-limits.json' };

  it('prints each folder against its limit, says over limit where it is, and exits 0 either way', async () => {
    const over = await go(
      base,
      files(reportOf({ 'src/webhook/a.ts': [11], 'src/payments/a.ts': [1] })),
    );
    expect(over.code).toBe(0);
    expect(over.text).toMatch(/src\/webhook\s+11 of 10\s+over limit/);
    expect(over.text).toMatch(/src\/payments\s+1 of 20\s+under the limit/);
    expect(over.text).toContain('report only');
    const fine = await go(base, files(reportOf({ 'src/webhook/a.ts': [1] })));
    expect(fine.code).toBe(0);
    expect(fine.text).not.toContain('over limit');
  });

  it('says that a report is not valid, and exits 0, for a report or a limits file that cannot be read', async () => {
    for (const deps of [
      files('not json'),
      files(reportOf({ 'src/webhook/a.ts': [1] }), 'not json'),
      {
        readFile: async () => {
          throw new Error('no such file');
        },
      },
    ]) {
      const r = await go(base, deps);
      expect(r.code).toBe(0);
      expect(r.text).toMatch(/could not read/);
      expect(r.text).not.toMatch(/\b0 of\b/);
    }
  });

  it('writes nothing: it has no way to, and the source holds no call that writes, deletes or starts anything', () => {
    const source = readFileSync(new URL('../scripts/mutation-limits.mjs', import.meta.url), 'utf8');
    expect(source).not.toMatch(
      /writeFile|appendFile|\brm\b|unlink|mkdir|rename|createWriteStream|child_process|execFile|spawn|fetch\(/,
    );
    expect(source).not.toMatch(/process\.exit\(/);
  });
});

describe('parseArgs', () => {
  it('reads --report and --limits, and has the default files', () => {
    expect(parseArgs([])).toEqual({
      report: 'reports/mutation/mutation.json',
      limits: 'mutation-limits.json',
    });
    expect(parseArgs(['--report', 'r.json', '--limits', 'l.json'])).toEqual({
      report: 'r.json',
      limits: 'l.json',
    });
  });

  it("refuses --enforce, which is not built and is the owner's later choice, and any other option", () => {
    expect(() => parseArgs(['--enforce'])).toThrow(/enforce/);
    for (const bad of [['--nope'], ['--report'], ['x'], ['--report', '--limits']]) {
      expect(() => parseArgs(bad), bad.join(' ')).toThrow(/usage/);
    }
  });
});
