import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { REASON_CODES } from '../scripts/evals-gate-reasons.mjs';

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
