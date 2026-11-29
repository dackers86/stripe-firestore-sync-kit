import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const text = readFileSync(resolve(root, 'AGENTS.md'), 'utf8');
const block = /<!-- standards:start -->([\s\S]*?)<!-- standards:end -->/.exec(text)?.[1] ?? '';

/** Every limit and caveat that the guidance holds, as the words that carry it. A rule cut by accident fails here. */
const KEPT: readonly string[] = [
  // 1 commits
  '`type(optional scope): summary`',
  'scope: the module changed, or `*` if generic across modules',
  'feat, fix, docs, refactor, test, ci, chore, style, perf, build, revert',
  'imperative',
  'lower case',
  'no full stop',
  'at most 72 characters',
  'body says why',
  '`BREAKING CHANGE:`',
  'no trailers',
  // 2 atomic
  'one logical change',
  'builds and passes on its own',
  'same commit',
  'never mix unrelated',
  'no wip, fixup, squash or placeholder commits',
  // 3 branches
  '`username/short-name`',
  '`feature-name/short-description`',
  'at most three words per part',
  '`main` is exempt',
  // 4 pull requests
  'Split large work',
  'three parts',
  '`## Description`',
  '`## Acceptance criteria`',
  '`- [ ] ...`',
  'ticked before merge',
  '`## Testing`',
  '3 to 6',
  'NOT tested',
  'documentation only change',
  'head hashes',
  'coverage numbers',
  // 5 internal
  'slice, sprint or ticket labels',
  'names of agents, teams or people',
  'who reviewed or approved',
  'internal file paths',
  'tool and model names',
  // 6, 7, 8 secrets, merging, public
  'NO SECRETS',
  'squash-merged',
  'acceptance criterion is ticked',
  '(#number)',
  'no list of intermediate commits',
  'NOTHING IS PUBLISHED',
  // 9 timeless
  'TIMELESS',
  'dated test or audit reports',
  'run logs',
  'first-person narration',
  'one-line maturity label',
  'not in the tree',
  '`.hygiene-allow`',
  '`hygiene-allow: RULE reason`',
  'changelog',
  'first-person pronouns',
  'internal wording',
  'to-do markers',
  'status label longer than 40 characters',
  'first status line only',
  'names of individual people are not detected',
  'private list',
  // before a pull request
  'node scripts/standards-check.mjs commits origin/main..HEAD',
  'node scripts/standards-check.mjs branch "$(git branch --show-current)"',
  'node scripts/standards-check.mjs pr pr-body.md',
  'node scripts/standards-check.mjs terms pr-body.md',
  'node scripts/standards-check.mjs secrets pr-body.md',
  'node scripts/standards-check.mjs hygiene .',
  'node scripts/standards-check.mjs squash title.txt body.txt',
  'not a review',
];

describe('AGENTS.md', () => {
  it('keeps the two markers that the standards evaluation reads, once each and in order', () => {
    expect(text.match(/<!-- standards:start -->/g)).toHaveLength(1);
    expect(text.match(/<!-- standards:end -->/g)).toHaveLength(1);
    expect(text.indexOf('<!-- standards:start -->')).toBeLessThan(
      text.indexOf('<!-- standards:end -->'),
    );
  });

  it('keeps every rule, limit and caveat in the standards block', () => {
    const squashed = block.replace(/\s+/g, ' ').toLowerCase();
    for (const phrase of KEPT) expect(squashed, phrase).toContain(phrase.toLowerCase());
    for (let n = 1; n <= 9; n += 1)
      expect(block, `rule ${String(n)}`).toMatch(new RegExp(`^${String(n)}\\. `, 'm'));
  });

  it('is short: at most 4.8 KB (it was 5.7 KB) and 20 lines that carry text', () => {
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(4800);
    const lines = text.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('<!--'));
    expect(lines.length).toBeLessThanOrEqual(20);
  });

  it('says to deploy only to the named test project and follow the checklist, not never to deploy', () => {
    expect(text).not.toMatch(/never[^.\n]*\bdeployment\b/i);
    expect(text).toMatch(/deploy only to the (?:dedicated )?test project/i);
    const link = /`(docs\/[a-z-]+\.md)`/.exec(
      text.slice(0, text.indexOf('<!-- standards:start -->')),
    )?.[1];
    expect(link).toBe('docs/deployment-checklist.md');
    expect(existsSync(resolve(root, link ?? 'missing'))).toBe(true);
  });

  it('still points to the guide and the checker', () => {
    expect(text).toContain('okf/index.md');
    expect(text).toContain('scripts/standards-check.mjs');
  });
});
