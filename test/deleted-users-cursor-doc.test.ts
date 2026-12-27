import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(root, 'docs/operations.md'), 'utf8').replace(/\s+/g, ' ');
const source = readFileSync(resolve(root, 'src/auth/check-deleted-users.ts'), 'utf8').replace(
  /\s+/g,
  ' ',
);

describe('startAfter of the deleted-users check is described as the cursor of an earlier run', () => {
  it('the operations page says what a custom store must give', () => {
    expect(page).toContain('give every mapping a `cursor` that is a string');
    expect(page).toContain('by the bytes of that cursor');
  });

  it('the option comment does not call it a user id', () => {
    expect(source).toContain('the `next` of an earlier run, kept as it is');
    expect(source).not.toContain('whose user id comes after this one');
  });
});
