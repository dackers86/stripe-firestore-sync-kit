import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(root, 'docs/mobile-payment-sheet.md'), 'utf8');

describe('the payment sheet page: a repeat call inside the window', () => {
  it('does not say every call creates a new payment intent, since a repeat returns the same one', () => {
    expect(page).not.toContain('Each call creates a new payment intent.');
  });
});
