import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The product pages say the kit works with test and live keys. "Test mode only" may stay where it is about the repository's own tests and checks.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HISTORICAL = new Set(['docs/deployed-run.md', 'docs/function-kit-design.md']);
const pages = [
  'README.md',
  'SECURITY.md',
  'package.json',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`)
    .filter((name) => !HISTORICAL.has(name)),
];
const OLD = /test[- ]mode[- ]only|only in test mode|works in test mode|in test mode only/i;
const ABOUT_TESTS =
  /\btests?\b|testing|\bchecks?\b|\bCI\b|repository's|the project's|emulator|test plan/i;

describe('the product pages do not say the kit is test mode only', () => {
  for (const page of pages) {
    it(`${page} keeps the old wording out, except about the tests and checks`, () => {
      const text = readFileSync(join(root, page), 'utf8');
      const offending = text
        .split('\n')
        .filter((line) => OLD.test(line) && !ABOUT_TESTS.test(line));
      expect(offending, page).toEqual([]);
    });
  }
});

describe('the guide states the mode rules as the project decided them', () => {
  const guide = readFileSync(join(root, 'docs/installation-guide.md'), 'utf8');
  it('requires a separate Firebase project for test and for live, and says why', () => {
    expect(guide).toContain('This is required practice');
    expect(guide).toContain('stored records do not say which mode they came from');
    expect(guide).not.toMatch(/separate (Firebase )?projects?[^.]*\b(optional|recommended)\b/i);
  });
  it('calls the restricted key a recommendation', () => {
    expect(guide).toContain('A restricted key is recommended, not required.');
  });
});
