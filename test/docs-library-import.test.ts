import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The main entry of the package is the three functions of the kit. Code that uses the library takes it from the ./lib entry, so every page
// and the example app import it from there: the main entry declares settings and functions that a codebase of its own does not want.
const root = resolve(import.meta.dirname, '..');
const NAME = '@dacks_developer/stripe-firestore-sync-kit';
const read = (path: string): string => readFileSync(join(root, path), 'utf8');
const FILES = [
  'README.md',
  ...readdirSync(join(root, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `docs/${name}`),
  ...readdirSync(join(root, 'test-app/functions/src'))
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `test-app/functions/src/${name}`),
];

/** -> the specifiers of the package that a text imports or requires. */
export function packageImports(text: string): string[] {
  return [
    ...text.matchAll(/(?:\bfrom\s+|\brequire\(\s*|\bimport\(\s*)'(@dacks_developer\/[^']+)'/g),
  ].map((m) => m[1] ?? '');
}

describe('the pages and the example app use the library through its ./lib entry', () => {
  it('reads imports and requires of the package', () => {
    expect(
      packageImports(
        `import { a } from '${NAME}/lib';\nconst b = require('${NAME}');\nawait import('${NAME}/lib');\nimport x from 'stripe';`,
      ),
    ).toEqual([`${NAME}/lib`, NAME, `${NAME}/lib`]);
  });

  it('imports nothing from the main entry or another subpath', () => {
    const used = FILES.flatMap((file) => packageImports(read(file)).map((spec) => [file, spec]));
    expect(used.length).toBeGreaterThan(10);
    expect(used.filter(([, spec]) => spec !== `${NAME}/lib`)).toEqual([]);
  });
});
