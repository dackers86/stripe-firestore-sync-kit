import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REASON_CODES } from '../scripts/evals-gate-reasons.mjs';
import { STANDARDS_REASON_CODES } from '../scripts/evals-gate-standards-reasons.mjs';

describe('the rule names of a gate run', () => {
  it('are the rules of the checker, so a new rule is not shown as other', () => {
    const source = readFileSync(new URL('../scripts/standards-check.mjs', import.meta.url), 'utf8');
    const found = new Set([
      ...[...source.matchAll(/\bv\("([a-z0-9-]+)"/g)].map((m) => m[1]),
      ...[...source.matchAll(/"(hygiene-[a-z-]+)"/g)].map((m) => m[1]),
    ]);
    expect([...REASON_CODES].sort()).toEqual([...found].sort());
  });

  it('has no duplicate, and nothing but plain lower case names', () => {
    expect(new Set(REASON_CODES).size).toBe(REASON_CODES.length);
    for (const code of REASON_CODES) expect(code).toMatch(/^[a-z][a-z-]{1,40}$/);
    expect(REASON_CODES).toContain('hygiene-todo');
    expect(REASON_CODES).not.toContain('other');
  });
});

describe('the reason codes of the standards evaluation', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
  const sanitise = (text) => text.replace(/[^a-z0-9-]/g, '-');
  const ids = (text) => [...text.matchAll(/id: "([a-z0-9-]+)"/g)].map((m) => m[1]);
  const section = (checker, name) =>
    new RegExp(`${name} = \\[([\\s\\S]*?)\\];`).exec(checker)?.[1] ?? '';

  it('are the rule names of the checker and the codes of the grader of the evaluation, so none is shown as unknown', () => {
    const checker = read('scripts/standards-check.mjs');
    const grader = read('evals/standards/grade.mjs');
    const expected = [
      ...[...checker.matchAll(/\bv\("([a-z0-9-]+)"/g)].map((m) => m[1]),
      ...[...checker.matchAll(/"(hygiene-[a-z-]+)"/g)].map((m) => m[1]),
      ...ids(section(checker, 'TESTING_JARGON')).map((id) => `pr-testing-jargon-${id}`),
      ...ids(section(checker, 'INTERNAL_PATTERNS')),
      ...ids(section(checker, 'SECRET_PATTERNS')).map((id) => `secret-${id}`),
      ...[...grader.matchAll(/reasons: \['([a-z-]+)'\]/g)].map((m) => m[1]),
      ...[...grader.matchAll(/reasons\.push\(['`][a-z]+: ([a-z][a-z-]+)(?=[ '`(])/g)].map(
        (m) => m[1],
      ),
    ].map(sanitise);
    expect(expected.length).toBeGreaterThan(50);
    for (const code of expected) {
      if (!code.endsWith('-')) expect(STANDARDS_REASON_CODES, code).toContain(code);
    }
  });

  it('include the codes of the commit checks, are sorted, and have no duplicate', () => {
    expect([...STANDARDS_REASON_CODES]).toEqual([...STANDARDS_REASON_CODES].sort());
    expect(new Set(STANDARDS_REASON_CODES).size).toBe(STANDARDS_REASON_CODES.length);
    for (const code of REASON_CODES) expect(STANDARDS_REASON_CODES, code).toContain(code);
    expect(STANDARDS_REASON_CODES).not.toContain('other');
  });
});
