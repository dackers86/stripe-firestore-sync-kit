import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  formatMarkdown,
  formatSummary,
  parseArgs,
  selectFiles,
  summarise,
} from '../scripts/mutation-report.mjs';

const REPORT_FILE = new URL('./fixtures/mutation/mutants.json', import.meta.url);
const report = JSON.parse(readFileSync(REPORT_FILE, 'utf8'));

describe('selectFiles', () => {
  it('keeps source files under src, once each and sorted, and drops everything else', () => {
    expect(
      selectFiles([
        'src/webhook/handler.ts',
        'src/checkout/create-session.ts',
        'src/webhook/handler.ts',
        ' src/payments/handlers.ts ',
        'src/index.ts',
        'src/types.d.ts',
        'test/webhook-handler.test.ts',
        'scripts/mutation-report.mjs',
        'docs/features.md',
        'src/../package.json',
        'src/notes.md',
        'package.json',
      ]),
    ).toEqual([
      'src/checkout/create-session.ts',
      'src/payments/handlers.ts',
      'src/webhook/handler.ts',
    ]);
    expect(selectFiles([])).toEqual([]);
  });
});

describe('parseArgs', () => {
  it('defaults to origin/main and reads --base, --files and --from-report', () => {
    expect(parseArgs([])).toEqual({ base: 'origin/main' });
    expect(parseArgs(['--base', 'example-owner/x'])).toEqual({ base: 'example-owner/x' });
    expect(parseArgs(['--files', 'src/a.ts, src/b.ts'])).toEqual({
      base: 'origin/main',
      files: ['src/a.ts', 'src/b.ts'],
    });
    expect(parseArgs(['--from-report', 'r.json'])).toEqual({
      base: 'origin/main',
      fromReport: 'r.json',
    });
  });

  it('refuses anything else, and a base that could be taken for an option', () => {
    for (const bad of [
      ['--nope'],
      ['--base'],
      ['--base', '--files'],
      ['--base', 'a b'],
      ['--files'],
      ['--from-report'],
      ['extra'],
    ]) {
      expect(() => parseArgs(bad), JSON.stringify(bad)).toThrow(/usage/);
    }
  });
});

describe('summarise', () => {
  const summary = summarise(report);

  it('counts every status of the report', () => {
    expect(summary.counts).toEqual({
      killed: 2,
      timeout: 1,
      survived: 3,
      noCoverage: 1,
      compileError: 1,
      runtimeError: 1,
      ignored: 1,
      pending: 0,
      total: 10,
    });
    expect(summary.detected).toBe(3); // killed and timed out
    expect(summary.valid).toBe(7); // caught, survived and not covered: errors and ignored are left out
  });

  it('lists the survivors and the mutants no test covers, sorted by file, line and column', () => {
    expect(summary.survivors.map((s) => `${s.file}:${s.line}:${s.column}:${s.covered}`)).toEqual([
      'src/subscriptions/order.ts:3:2:true',
      'src/subscriptions/order.ts:8:10:true',
      'src/webhook/signature.ts:20:9:true',
      'src/webhook/signature.ts:31:1:false',
    ]);
  });

  it('copes with an empty or odd report', () => {
    for (const odd of [
      undefined,
      null,
      {},
      { files: {} },
      { files: { a: {} } },
      { files: { a: { mutants: [{ status: 'Strange' }] } } },
    ]) {
      expect(summarise(odd).counts.total).toBe(0);
    }
  });
});

describe('formatSummary', () => {
  const lines = formatSummary(summarise(report));
  const text = lines.join('\n');

  it('gives the counts first, then the survivors by file and line, then the count of caught mutants', () => {
    expect(lines[0]).toBe('Mutants: 10 in total');
    expect(text).toContain('  killed: 2');
    expect(text).toContain('  timed out (counted as caught): 1');
    expect(text).toContain('  survived: 3');
    expect(text).toContain('  no test covers them: 1');
    expect(text).toContain('  could not run (compile or runtime error): 2');
    expect(text).toContain('Survivors (4):');
    expect(text).toContain(
      '  src/webhook/signature.ts\n    line 20, column 9: EqualityOperator -> <= (survived)',
    );
    expect(text).toContain('    line 31, column 1: BlockStatement -> {} (no test covers it)');
    expect(lines.at(-1)).toBe('Caught 3 of 7 mutants that could run.');
  });

  it('never prints a percentage, and never a score without the counts', () => {
    expect(text).not.toMatch(/%/);
    expect(text.indexOf('Mutants:')).toBeLessThan(text.indexOf('Caught '));
  });

  it('puts a long or multi-line replacement on one short line', () => {
    const long = text.split('\n').find((l) => l.includes('ArithmeticOperator'));
    expect(long).toBe(
      '    line 3, column 2: ArithmeticOperator -> a b with a line break and a very long replacement text that … (survived)',
    );
  });

  it('says so when nothing survived', () => {
    const none = formatSummary(
      summarise({
        files: {
          'src/a.ts': {
            mutants: [{ status: 'Killed', location: { start: { line: 1, column: 1 } } }],
          },
        },
      }),
    );
    expect(none.join('\n')).toContain('No survivors: every mutant that could run was caught.');
    expect(none.at(-1)).toBe('Caught 1 of 1 mutants that could run.');
  });
});

describe('summarise of only some files', () => {
  it('counts the mutants of the files it is given and no others, because an earlier run can leave results of other files in the report', () => {
    const all = summarise(report);
    const one = summarise(report, ['src/webhook/signature.ts']);
    expect(one.counts.total).toBeLessThan(all.counts.total);
    expect(new Set(one.survivors.map((s) => s.file))).toEqual(
      new Set(['src/webhook/signature.ts']),
    );
    const sum = [
      'src/webhook/signature.ts',
      'src/subscriptions/order.ts',
      'src/checkout/memory-store.ts',
    ]
      .map((f) => summarise(report, [f]).counts.total)
      .reduce((a, b) => a + b, 0);
    expect(sum).toBe(all.counts.total);
    expect(summarise(report, ['src/none.ts']).counts.total).toBe(0);
    expect(summarise(report, undefined).counts.total).toBe(all.counts.total);
    expect(summarise(report, []).counts.total).toBe(all.counts.total); // no list means everything, as for a report that is only read
  });
});

describe('--markdown', () => {
  it('is read with a file name, and refused without one or with an option in its place', () => {
    expect(parseArgs(['--markdown', 'summary.md'])).toEqual({
      base: 'origin/main',
      markdown: 'summary.md',
    });
    expect(() => parseArgs(['--markdown'])).toThrow(/usage/);
    expect(() => parseArgs(['--markdown', '--base'])).toThrow(/usage/);
  });
});

describe('formatMarkdown', () => {
  const summary = summarise(report);

  it('gives the counts in a table, the files that were mutated, the survivors by file with their lines, and never a percentage', () => {
    const text = formatMarkdown(summary, ['src/webhook/handler.ts']);
    expect(text).toContain('### Mutation report');
    expect(text).toContain('report only');
    expect(text).toMatch(
      /\| Mutants \| Killed \| Timed out \| Survived \| Not covered \| Could not run \| Ignored \|/,
    );
    expect(text).toContain(
      `| ${String(summary.counts.total)} | ${String(summary.counts.killed)} |`,
    );
    expect(text).toContain('`src/webhook/handler.ts`');
    expect(text).toMatch(/Caught \d+ of \d+ mutants that could run/);
    expect(text).not.toMatch(/\d\s*%|percent/i);
    for (const s of summary.survivors) expect(text).toContain(`\`${s.file}\``);
  });

  it('says so when nothing survived, and when there was nothing to mutate', () => {
    const none = {
      counts: { ...summary.counts, survived: 0, noCoverage: 0 },
      survivors: [],
      detected: 5,
      valid: 5,
    };
    expect(formatMarkdown(none, ['src/a.ts'])).toContain('No survivors');
    expect(formatMarkdown(undefined, [])).toContain('No changed source files');
  });

  it('keeps the list of survivors short for a step summary: at most 30 files, then a count of the rest, and no mutated text', () => {
    const many = {
      ...summary,
      survivors: Array.from({ length: 40 }, (_, i) => ({
        file: `src/f${String(i).padStart(2, '0')}.ts`,
        line: 1,
        column: 1,
        mutator: 'X',
        replacement: 'SECRET-REPLACEMENT-TEXT',
        covered: true,
      })),
    };
    const text = formatMarkdown(many, []);
    expect(text.match(/^- `src\//gm)).toHaveLength(30);
    expect(text).toContain('and 10 more files');
    expect(text).not.toContain('SECRET-REPLACEMENT-TEXT');
  });
});
