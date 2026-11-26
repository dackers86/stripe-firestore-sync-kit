import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const guide = readFileSync(
  resolve(import.meta.dirname, '..', 'docs', 'function-kit-setup.md'),
  'utf8',
);

/** The first fenced block of the given language after the heading. */
function block(heading: string, language: string): string {
  const start = guide.indexOf(heading);
  const open = guide.indexOf('```' + language + '\n', start);
  return guide.slice(open + language.length + 4, guide.indexOf('\n```', open + 4));
}

describe('the function kit setup guide', () => {
  it('says what is not proven and what the install does not do', () => {
    expect(guide).toMatch(/not proven/i);
    expect(guide).toContain('firebase functions:kits:install');
    expect(guide).toContain('file:..');
    expect(guide).toContain('--no-audit --no-fund');
    expect(guide).toMatch(/not installable from a registry/i);
  });

  it('states the required separate projects and the things the kit does not do', () => {
    expect(guide).toMatch(/Test and live use separate Firebase projects/);
    expect(guide).toMatch(/required practice/);
    expect(guide).toMatch(/no rate limiting/i);
    expect(guide).toMatch(/no App Check/i);
    expect(guide).toMatch(/Refunds and disputes do not change entitlements/);
  });

  it('names the secrets with the plain names the emulator reads', () => {
    expect(guide).toContain('STRIPE_API_KEY=sk_test_');
    expect(guide).toContain('STRIPE_WEBHOOK_SECRET=whsec_');
    expect(guide).toContain('`misconfigured`');
  });

  it('gives a firebase.json entry that names the kit, its source and its instance', () => {
    const config = JSON.parse(block('## Install', 'json')) as {
      functions: { kit: string; source: string; instances: Record<string, string> }[];
    };
    expect(config.functions).toHaveLength(1);
    expect(config.functions[0]?.kit).toBe('stripe');
    expect(config.functions[0]?.source).toBe('function-kits/stripe/source');
    expect(config.functions[0]?.instances).toEqual({
      stripe: 'function-kits/stripe/config-stripe',
    });
  });
});
