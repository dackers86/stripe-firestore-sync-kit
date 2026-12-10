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
  it('installs the kit by name, and a change from a clone with an install and a build', () => {
    expect(guide).toContain(
      'firebase functions:kits:install --package @dacks_developer/stripe-firestore-sync-kit@next',
    );
    expect(guide).toContain('firebase-tools 15.32.0 or later');
    expect(guide).toContain('npm ci --no-audit --no-fund\n   npm run build');
  });

  it('is a setup page, not a report of a run', () => {
    expect(guide).not.toMatch(/not proven|was not run|were run locally|The run showed/);
  });

  it('states the required separate projects and the things the kit does not do', () => {
    expect(guide).toMatch(/Test and live use separate Firebase projects/);
    expect(guide).toMatch(/required practice/);
    expect(guide).toMatch(/no rate limiting/i);
    expect(guide).toMatch(/Refunds and disputes do not change entitlements/);
  });

  it('says that App Check is off by default, to turn it on, what stays open, and the cap', () => {
    expect(guide).toContain('`ENFORCE_APP_CHECK` is `off` by default');
    expect(guide).toMatch(/Turn it on before going live/);
    expect(guide).toMatch(/While it is off, anyone who can sign in/);
    expect(guide).toMatch(/Neither setting limits calls per user/);
    expect(guide).toContain('`CALLABLE_MAX_INSTANCES` caps');
    expect(block('## Install', 'text')).toContain(
      'ENFORCE_APP_CHECK=off\nCALLABLE_MAX_INSTANCES=10\nFUNCTION_DEFAULT_REGION=us-central1',
    );
  });

  it('names the secrets with the plain names the emulator reads', () => {
    expect(guide).toContain('STRIPE_API_KEY=sk_test_');
    expect(guide).toContain('STRIPE_WEBHOOK_SECRET=whsec_');
    expect(guide).toContain('ERASED_MARK_KEY=');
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
