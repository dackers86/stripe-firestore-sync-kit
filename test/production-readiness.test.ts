import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const doc = readFileSync(resolve(root, 'docs/production-readiness.md'), 'utf8');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const spans = [...doc.matchAll(/`([^`]+)`/g)].map((m) => m[1] ?? '');

describe('docs/production-readiness.md points only at things that exist', () => {
  it('names an npm script that exists for every `npm run <script>`', () => {
    const named = new Set(
      spans.flatMap((s) => [...s.matchAll(/npm run ([a-z][a-z0-9:-]*)/g)].map((m) => m[1] ?? '')),
    );
    expect(named.size).toBeGreaterThan(10);
    for (const script of named) expect(pkg.scripts, script).toHaveProperty(script);
  });

  it('names a file or folder that exists for every path in a code span', () => {
    const paths = spans
      .flatMap((s) => s.split(/[\s;,]+/))
      .map((s) => s.replace(/^[(]+|[)]+$/g, ''))
      .filter((s) =>
        /^(docs|src|test|scripts|evals|examples|\.github)\/[A-Za-z0-9_./-]+$|^[A-Za-z0-9_.-]+\.(md|json|rules|ts|mjs)$/.test(
          s,
        ),
      )
      .filter((s) => !s.includes('*'));
    expect(paths.length).toBeGreaterThan(20);
    for (const path of new Set(paths)) expect(existsSync(resolve(root, path)), path).toBe(true);
  });

  it('numbers its items without a gap, and each of items 1 to 18 and L1 to L7 appears once', () => {
    const ids = [...doc.matchAll(/^\| (L?\d+) +\|/gm)].map((m) => m[1] ?? '');
    const expected = [
      ...Array.from({ length: 18 }, (_, i) => String(i + 1)),
      ...Array.from({ length: 7 }, (_, i) => `L${String(i + 1)}`),
    ];
    expect(ids).toEqual(expected);
  });

  it('is honest about what it does not cover: every blocked item says what it is blocked on', () => {
    const blocked = doc.slice(
      doc.indexOf('## Needs a real project'),
      doc.indexOf('## Criteria for 1.0'),
    );
    const rows = blocked.split('\n').filter((l) => /^\| L\d/.test(l));
    expect(rows).toHaveLength(7);
    for (const row of rows) expect(row.split('|')[4]?.trim().length, row).toBeGreaterThan(10);
    expect(doc).toContain('A blocked item is not a pass');
  });

  it('keeps item 2 true: it names the test that compares the two step lists, and that test exists', () => {
    expect(doc).toContain('`npx vitest run test/ci-steps.test.ts`');
    expect(existsSync(resolve(root, 'test/ci-steps.test.ts'))).toBe(true);
  });

  it('keeps item 5 true: a workflow runs the upstream watch and starts as a dry run', () => {
    const workflow = readFileSync(resolve(root, '.github/workflows/upstream-watch.yml'), 'utf8');
    expect(workflow).toContain('node scripts/upstream-watch.mjs');
    expect(workflow).toContain('--dry-run');
  });

  it('gives every item a check and a pass condition: a command or a file in a code span for the checked ones, and a stated way to check for the blocked ones', () => {
    const rows = doc
      .split('\n')
      .filter((l) => /^\| (?:L?\d+) +\|/.test(l))
      .map((l) =>
        l
          .replaceAll('\\|', '\u0001')
          .split('|')
          .slice(1, -1)
          .map((c) => c.trim()),
      );
    expect(rows).toHaveLength(25);
    for (const [id = '', criterion = '', check = '', third = ''] of rows) {
      expect(criterion.length, `${id} criterion`).toBeGreaterThan(20);
      expect(third.length, `${id} third column`).toBeGreaterThan(10);
      if (id.startsWith('L')) {
        expect(check.length, `${id} how it is checked`).toBeGreaterThan(40);
      } else {
        expect(check, `${id} check`).toMatch(/`[^`]+`/);
      }
    }
  });

  it('links only to files that exist, and does not copy another document: a link, not its text', () => {
    const links = [...doc.matchAll(/\]\((?!https?:|#)([^)#]+)/g)].map((m) => m[1] ?? '');
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(existsSync(resolve(root, 'docs', link)), link).toBe(true);
  });

  it('writes the 1.0 criteria: every item passes, the coverage thresholds and the mutation limits hold, no upstream drift is open, and the owner decides', () => {
    const criteria = doc.slice(doc.indexOf('## Criteria for 1.0'));
    expect(criteria).toContain('Items 1 to 18 pass');
    expect(criteria).toContain('Items L1 to L7 pass');
    expect(criteria).toMatch(/Coverage: .*\(item 17\)/);
    expect(criteria).toMatch(/limits in `mutation-limits.json` hold \(item 9\)/);
    expect(criteria).toMatch(/no issue labelled `upstream-change` is open/);
    expect(criteria).toMatch(/the owner decides to publish/);
  });

  it('points item 9 at the limits file and the script that reports against it, and neither is an invented target', () => {
    const row = doc.split('\n').find((l) => l.startsWith('| 9 ')) ?? '';
    expect(row).toContain('`mutation-limits.json`');
    expect(row).toContain('`npm run mutation:limits`');
    expect(row).not.toMatch(/numeric target|percent|%/);
    expect(existsSync(resolve(root, 'mutation-limits.json'))).toBe(true);
    expect(pkg.scripts).toHaveProperty('mutation:limits');
  });
});

describe('the criteria for 1.0 state the numbers the configuration holds', () => {
  const criteria = doc.slice(doc.indexOf('## Criteria for 1.0'));
  const vitestConfig = readFileSync(resolve(root, 'vitest.config.ts'), 'utf8');
  const limits = JSON.parse(readFileSync(resolve(root, 'mutation-limits.json'), 'utf8')) as {
    limits: Record<string, number>;
  };

  it('gives the coverage thresholds that vitest.config.ts sets', () => {
    expect(vitestConfig).toMatch(/statements: 90,\s*branches: 90,\s*functions: 90,\s*lines: 90,/);
    expect(vitestConfig).toMatch(
      /perFile: \{ statements: 60, branches: 60, functions: 60, lines: 60 \}/,
    );
    expect(criteria).toContain('90 percent overall on statements, branches, functions and lines');
    expect(criteria).toContain('60 percent for each file');
  });

  it('names the mutation limits file and a folder of src that it limits', () => {
    expect(criteria).toContain('`mutation-limits.json`');
    expect(Object.keys(limits.limits).length).toBeGreaterThan(5);
    for (const folder of Object.keys(limits.limits)) expect(folder.startsWith('src/')).toBe(true);
  });

  it('names the upstream label that item 5 checks', () => {
    expect(criteria).toContain('`upstream-change`');
  });
});
