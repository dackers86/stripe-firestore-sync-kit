import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

const row = (name: string): string =>
  read('docs/function-kit.md')
    .split('\n')
    .find((line) => line.startsWith(`| \`${name}\``)) ?? '';

describe('the function kit settings page', () => {
  it.each(['CHECKOUT_SUCCESS_URLS', 'CHECKOUT_CANCEL_URLS', 'PORTAL_RETURN_URLS'])(
    'says that %s is required and what an empty list gives',
    (name) => {
      const cells = row(name).split('|');
      expect(cells[2]).toMatch(/required/);
      expect(cells[2]).toContain('`misconfigured`');
    },
  );
});

describe('the first payment page', () => {
  it('gives the code the callable function answers for a page address', () => {
    expect(read('docs/first-payment-test-mode.md')).toMatch(
      /page address that is not in the lists with `invalid-argument`/,
    );
  });
});

describe('scripts that call getAuth', () => {
  it.each(['docs/live-setup.md', 'docs/operations.md'])(
    'start the app first in every script of %s',
    (file) => {
      const blocks = [...read(file).matchAll(/```js\n([\s\S]*?)```/g)].map((m) => m[1] ?? '');
      const withAuth = blocks.filter((block) => /getAuth\(\)/.test(block));
      expect(withAuth.length).toBeGreaterThan(0);
      for (const block of withAuth) {
        expect(block).toContain("import { initializeApp } from 'firebase-admin/app';");
        expect(block.indexOf('initializeApp();')).toBeGreaterThan(-1);
        expect(block.indexOf('initializeApp();')).toBeLessThan(block.indexOf('getAuth()'));
      }
    },
  );
});
