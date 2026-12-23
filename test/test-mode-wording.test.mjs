import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The product pages say the kit works with test and live keys. "Test mode only" may stay where it is about the repository's own tests and checks.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pages = [
  'README.md',
  'SECURITY.md',
  'package.json',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
];
const OLD = /test[- ]mode[- ]only|only in test mode|works in test mode|in test mode only/i;
const ABOUT_TESTS =
  /\btests?\b|testing|\bchecks?\b|\bCI\b|repository's|the project's|emulator|test plan/i;

// The secret name a sample reads is STRIPE_KEY, the same for both modes. The old name must not come back in a product page or a sample.
const SAMPLE_FILES = [
  'README.md',
  'SECURITY.md',
  '.env.example',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
  ...['checkout-and-portal', 'entitlement-claims'].flatMap((dir) => [
    `examples/${dir}/README.md`,
    `examples/${dir}/index.ts`,
  ]),
];

describe('the samples and product pages use one secret name for both modes', () => {
  for (const file of SAMPLE_FILES) {
    it(`${file} does not name the old test-only secret`, () => {
      expect(readFileSync(join(root, file), 'utf8'), file).not.toContain('STRIPE_TEST_KEY');
    });
  }
});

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

// The kit takes a secret or restricted key of either mode and reads the mode from it, so a page must not say that a live or restricted key is refused.
const examplePages = readdirSync(join(root, 'examples'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .flatMap((entry) => [`examples/${entry.name}/README.md`, `examples/${entry.name}/index.ts`])
  .filter((file) => existsSync(join(root, file)));
const KEY_PAGES = [
  'README.md',
  'SECURITY.md',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
  ...examplePages,
];
const LIVE_KEY_REFUSED =
  /\b(?:live|restricted)\b[^.\n]{0,80}\bkeys?\b[^.\n]{0,80}\brefus|\brefus\w*\b[^.\n]{0,80}\b(?:live|restricted)\b[^.\n]{0,20}\bkeys?\b/i;
// Only the repository's own tests, checks and CI may keep such a sentence; "test mode" in a product sentence does not exempt it.
const REPO_TESTS =
  /\bCI\b|repository|emulator|integration|test plan|tests? and checks?|checks? and tests?|\bthe (?:tests?|checks?)\b/i;

describe('the pages say the key decides the mode, and a live key takes real money', () => {
  for (const file of KEY_PAGES) {
    it(`${file} does not say that a live or restricted key is refused`, () => {
      // Quoted code (an error message or a name) is not prose: its words are skipped.
      const text = readFileSync(join(root, file), 'utf8').replace(/`[^`\n]*`/g, '``');
      const offending = text
        .split('\n')
        .filter((line) => LIVE_KEY_REFUSED.test(line) && !REPO_TESTS.test(line));
      expect(offending, file).toEqual([]);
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
