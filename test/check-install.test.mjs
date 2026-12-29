import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareExports, compareMain, probeProblems } from '../scripts/check-install.mjs';

describe('compareExports', () => {
  it('accepts the same names through ESM, through CommonJS and in the build', () => {
    expect(compareExports(['a', 'b'], ['a', 'b'], ['a', 'b'])).toEqual([]);
  });

  it('names a missing and an extra export in either format', () => {
    expect(compareExports(['a', 'b'], ['a'], ['a', 'b', 'c'])).toEqual([
      'ESM exports differ from the build: missing b',
      'CommonJS exports differ from the build: extra c',
    ]);
  });

  it('rejects a build that exports nothing', () => {
    expect(compareExports([], [], [])).toEqual(['the build exports nothing']);
  });
});

describe('compareMain', () => {
  it('accepts the three functions of the kit through ESM and CommonJS', () => {
    const three = ['createCheckoutSession', 'createPortalSession', 'stripeWebhook'];
    expect(compareMain(three, three)).toEqual([]);
  });

  it('ignores the optional confirm function, which deploys nothing while it is off', () => {
    const names = [
      'confirmCheckoutSession',
      'createCheckoutSession',
      'createPortalSession',
      'recoverMissedEvents',
      'stripeWebhook',
    ];
    expect(compareMain(names, names)).toEqual([]);
  });

  it('rejects a main entry that exports the library or misses a function', () => {
    expect(
      compareMain(
        ['createCheckoutSession', 'createPortalSession', 'createWebhookHandler', 'stripeWebhook'],
        ['createCheckoutSession', 'stripeWebhook'],
      ),
    ).toEqual([
      'the main entry through ESM exports createCheckoutSession, createPortalSession, createWebhookHandler, stripeWebhook; expected createCheckoutSession, createPortalSession, stripeWebhook',
      'the main entry through CommonJS exports createCheckoutSession, stripeWebhook; expected createCheckoutSession, createPortalSession, stripeWebhook',
    ]);
  });
});

describe('probeProblems', () => {
  const good = {
    signedOut: 'unauthenticated',
    signedIn: 'price_not_allowed',
    defaultApp: true,
  };

  it('accepts a callable that refuses a signed-out caller and answers a signed-in one', () => {
    expect(probeProblems('ESM', good)).toEqual([]);
  });

  it('catches a layout where the kit starts its default Firebase app in another copy', () => {
    expect(probeProblems('CommonJS', { ...good, defaultApp: false })).toEqual([
      'CommonJS: after a signed-in call the default Firebase app is missing from the firebase-admin the app installs; the kit started it in another copy',
    ]);
  });

  it('catches a callable that fails before it reaches the kit code', () => {
    expect(probeProblems('ESM', { ...good, signedIn: 'internal', signedOut: 'internal' })).toEqual([
      'ESM: a signed-out call answered internal; expected unauthenticated',
      'ESM: a signed-in call answered internal; expected price_not_allowed',
    ]);
  });
});

describe('the install command', () => {
  it('reads the local cache first but may ask the registry for package metadata, which the CI cache lacks', () => {
    const source = readFileSync(new URL('../scripts/check-install.mjs', import.meta.url), 'utf8');
    expect(source).toContain("'--prefer-offline'");
    expect(source).not.toContain("'--offline'");
  });
});
