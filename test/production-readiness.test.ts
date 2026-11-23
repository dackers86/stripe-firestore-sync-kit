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

  it('keeps item 2 true: every check of `npm run ci` is a step of the gates job', () => {
    const workflow = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');
    const steps = (pkg.scripts['ci'] ?? '')
      .split(' && ')
      .map((c) => c.replace('npm run ', '').trim());
    expect(steps.length).toBeGreaterThan(10);
    for (const step of steps) expect(workflow, step).toMatch(new RegExp(`npm run ${step}$`, 'm'));
  });

  it('keeps item 5 true: a workflow runs the upstream watch and starts as a dry run', () => {
    const workflow = readFileSync(resolve(root, '.github/workflows/upstream-watch.yml'), 'utf8');
    expect(workflow).toContain('node scripts/upstream-watch.mjs');
    expect(workflow).toContain('--dry-run');
  });
});
