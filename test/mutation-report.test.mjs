import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { formatSummary, parseArgs, selectFiles, summarise } from '../scripts/mutation-report.mjs';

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
    expect(parseArgs(['--base', 'dackers86/x'])).toEqual({ base: 'dackers86/x' });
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
