import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// The security policy says what the kit accepts and where test keys are used, and does not say the kit is test mode only.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const policy = readFileSync(join(root, 'SECURITY.md'), 'utf8');

describe('SECURITY.md', () => {
  it('says the kit accepts test and live keys, and reads the mode from each key', () => {
    expect(policy).toMatch(/accepts Stripe test and live keys/);
    expect(policy).toMatch(/reads the mode from each key/);
  });

  it('says test keys are used only for development, tests and CI', () => {
    expect(policy).toMatch(/test keys[^.]*only[^.]*development, tests and CI/i);
  });

  it('does not say the kit is test mode only', () => {
    expect(policy).not.toMatch(/test mode only/i);
  });
});
