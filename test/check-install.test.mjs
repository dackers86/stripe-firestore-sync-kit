import { describe, expect, it } from 'vitest';
import { compareExports, compareMain } from '../scripts/check-install.mjs';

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
