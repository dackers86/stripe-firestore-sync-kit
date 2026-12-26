import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// A packaged page may name a repository file only when it says that the file is in the repository, not in the package.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const packCheck = readFileSync(join(root, 'scripts', 'check-pack.mjs'), 'utf8');
const DOCUMENTS = [
  ...packCheck.match(/const DOCUMENTS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g),
].map((m) => m[1]);
const REQUIRED = [
  'LICENSE',
  'NOTICE',
  'README.md',
  'firestore.rules',
  'firestore.catalogue-display.rules',
  'package.json',
];
// The shrinkwrap is made at pack time (scripts/kit-shrinkwrap.mjs) and is in the package, not in the repository.
const SHIPPED = new Set([...REQUIRED, ...DOCUMENTS, 'npm-shrinkwrap.json']);
// Files the reader creates or has after installing, not repository files.
const READER_FILES = new Set([
  'firebase.json',
  'functions/index.js',
  'functions/package.json',
  'functions/.secret.local',
  'functions/read-record.mjs',
  'send-test-event.mjs',
]);
const NOTE = ' (in the repository, not in the package)';
const PACKAGED_PAGES = ['README.md', ...DOCUMENTS];
const REFERENCE =
  /`((?:docs|okf|scripts|test|src|examples|\.github|reports)\/[^`\s]+|[A-Za-z0-9_.-]+\.(?:md|mjs|ts|yml|json|rules|cjs|js))`/g;

describe('the packaged pages name repository files only as repository files', () => {
  it('the shipped list is read from the pack check', () => {
    expect(DOCUMENTS).toContain('docs/installation-guide.md');
    expect(SHIPPED.size).toBeGreaterThan(10);
  });

  for (const page of PACKAGED_PAGES) {
    it(`${page} names no repository file that is not shipped, unless the line says it is in the repository`, () => {
      const offending = [];
      for (const line of readFileSync(join(root, page), 'utf8').split('\n')) {
        for (const match of line.matchAll(REFERENCE)) {
          const name = match[1];
          if (SHIPPED.has(name) || READER_FILES.has(name) || name.startsWith('node_modules/'))
            continue;
          // the note must follow this name directly, so a note elsewhere on the line does not excuse it
          const after = line.slice(match.index + match[0].length);
          if (!after.startsWith(NOTE)) offending.push(name);
        }
      }
      expect(offending, page).toEqual([]);
    });
  }
});
