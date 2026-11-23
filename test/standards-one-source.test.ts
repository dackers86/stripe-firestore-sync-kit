import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/*
 * The commit, branch and pull request rules live in two places that a machine reads (the checker script and the pull request template) and in
 * one short prose block that an agent reads (between the standards markers in AGENTS.md). Every other copy of a rule drifts, so a rule phrase
 * outside those places fails this test. A page points to the checker instead.
 */
const root = resolve(import.meta.dirname, '..');

/** Phrases that state a rule. Each must be in the AGENTS.md block, and nowhere else but the places named in ALLOWED. */
const RULES: readonly { readonly id: string; readonly re: RegExp }[] = [
  { id: 'subject length', re: /\b72 characters\b/i },
  { id: 'commit size', re: /\b(?:400 lines|12 files)\b/i },
  { id: 'pull request size', re: /\b(?:15 commits|40 files)\b/i },
  { id: 'commit types', re: /feat, fix, docs, refactor/i },
  { id: 'branch format', re: /username\/short-name/i },
  { id: 'branch words', re: /\bat most three words\b/i },
  { id: 'one logical change', re: /\bone logical change\b/i },
  { id: 'no work in progress', re: /\bwip, fixup\b/i },
  { id: 'three parts', re: /\bthree parts?\b/i },
  { id: 'testing statements', re: /\b3 to 6\b/i },
  { id: 'squash merge', re: /\bsquash-merged\b/i },
];

/** Files that may state a rule, and why. A file that no longer states one fails the test, so an entry cannot go stale. */
const ALLOWED: Readonly<Record<string, string>> = {
  'AGENTS.md': 'the one prose block that an agent reads',
  '.github/pull_request_template.md': 'the pull request template is a source',
  'docs/vendored-checker-patch.md': 'describes the code of the checker itself',
  'evals/standards/README.md': 'says what the standards evaluation grades',
  'skills/kit-commit-changes/SKILL.md':
    'pending the move of the skills, which drops the restated rules',
  'skills/kit-okf-update/SKILL.md':
    'pending the move of the skills, which drops the restated rules',
  'skills/kit-pr-checklist/SKILL.md':
    'pending the move of the skills, which drops the restated rules',
};

const SKIP = new Set(['node_modules', '.git', 'dist', 'coverage', 'reports', '.stryker-tmp']);
function markdownFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : markdownFiles(path);
    return entry.name.endsWith('.md') && entry.name !== 'CHANGELOG.md' ? [path] : [];
  });
}
const files = new Map(
  markdownFiles(root).map((p) => [relative(root, p), readFileSync(p, 'utf8')] as const),
);

/** The rule phrases that each file states, for a map of file name to text, leaving out the files in `allowed`. */
function offenders(
  texts: ReadonlyMap<string, string>,
  allowed: Readonly<Record<string, string>> = ALLOWED,
): string[] {
  return [...texts].flatMap(([name, text]) =>
    name in allowed ? [] : RULES.filter((r) => r.re.test(text)).map((r) => `${name}: ${r.id}`),
  );
}
const block = /<!-- standards:start -->([\s\S]*?)<!-- standards:end -->/.exec(
  files.get('AGENTS.md') ?? '',
)?.[1];

describe('the standards rules have one prose source', () => {
  it('finds no rule phrase outside the allowed places', () => {
    expect(files.size).toBeGreaterThan(20);
    expect(offenders(files)).toEqual([]);
  });

  it('fails on a copy that is added, and not on a page that points to the checker', () => {
    const withCopy = new Map(files).set(
      'docs/new-page.md',
      'Subjects are at most 72 characters and branches are username/short-name.',
    );
    expect(offenders(withCopy)).toEqual([
      'docs/new-page.md: subject length',
      'docs/new-page.md: branch format',
    ]);
    const pointer = new Map(files).set(
      'docs/new-page.md',
      'The commit, branch and pull request rules are in AGENTS.md; check them with `node scripts/standards-check.mjs`.',
    );
    expect(offenders(pointer)).toEqual([]);
  });

  it('keeps every rule in the AGENTS.md block, so collapsing a copy drops no rule', () => {
    expect(block).toBeDefined();
    for (const rule of RULES) {
      if (rule.id === 'commit size' || rule.id === 'pull request size') continue; // held by the checker alone
      expect(rule.re.test(block ?? ''), rule.id).toBe(true);
    }
  });

  it('keeps the size limits in the checker, which is where they are enforced', () => {
    const checker = readFileSync(resolve(root, 'scripts/standards-check.mjs'), 'utf8');
    expect(checker).toMatch(/maxFiles\s*=\s*12|"--max-files"\) \?\? 12/);
    expect(checker).toMatch(/maxLines\s*=\s*400|"--max-lines"\) \?\? 400/);
    expect(checker).toMatch(/cs\.length > 15 \|\| files > 40/);
  });

  it('has no stale entry in the allowed list: each file exists and still states a rule', () => {
    for (const name of Object.keys(ALLOWED)) {
      const text = files.get(name);
      expect(text, `${name} exists`).toBeDefined();
      if (name === 'AGENTS.md') continue; // the block is checked above
      expect(
        RULES.some((r) => r.re.test(text ?? '')),
        `${name} states a rule`,
      ).toBe(true);
    }
  });
});
