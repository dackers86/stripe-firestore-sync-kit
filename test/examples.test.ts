import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as checkoutAndPortal from '../examples/checkout-and-portal/index.js';
import * as entitlementClaims from '../examples/entitlement-claims/index.js';
import * as scheduledBackfill from '../examples/scheduled-backfill/index.js';

// The examples are type-checked and imported by this test, so they cannot drift from the kit's exports without failing the checks.

const EXAMPLE_FILES = [
  '../examples/checkout-and-portal/index.ts',
  '../examples/entitlement-claims/index.ts',
  '../examples/scheduled-backfill/index.ts',
];

describe('checkout and portal example', () => {
  it('exports the checkout and portal callables and the webhook function', () => {
    expect(typeof checkoutAndPortal.createCheckout).toBe('function');
    expect(typeof checkoutAndPortal.openPortal).toBe('function');
    expect(typeof checkoutAndPortal.stripeWebhook).toBe('function');
  });
});

describe('checkout and portal example: the erased-user store', () => {
  // The example's source is read, not run: its callables need Firebase and Stripe. The erased-user store must reach both callables
  // (a sign-in token from before an erasure must not start a payment), with the secret it reads.
  const text = readFileSync(
    fileURLToPath(new URL('../examples/checkout-and-portal/index.ts', import.meta.url)),
    'utf8',
  );
  const STORE = 'erased: createFirestoreErasedStore(getFirestore(), { key: erasedKey.value() })';
  const checkoutConfig = text.slice(
    text.indexOf('function checkoutConfig'),
    text.indexOf('/** Callable: a signed-in user asks'),
  );
  const portal = text.slice(
    text.indexOf('export const openPortal'),
    text.indexOf('/** HTTP: the Stripe webhook'),
  );

  it('passes the store to createCheckoutSession', () => {
    expect(checkoutConfig).toContain(STORE);
  });

  it('passes the store to createPortalSession', () => {
    expect(portal).toContain(STORE);
  });

  it('gives both callables the erased-user secret', () => {
    expect(text.match(/onCall\(\{ secrets: \[stripeKey, erasedKey\] \}/g)?.length).toBe(2);
  });
});

describe('entitlement claims example', () => {
  it('exports the webhook function and the claim reader', () => {
    expect(typeof entitlementClaims.stripeWebhook).toBe('function');
    expect(typeof entitlementClaims.readAccess).toBe('function');
  });
});

describe('scheduled backfill example', () => {
  it('exports the scheduled function that recovers missed events', () => {
    expect(typeof scheduledBackfill.recoverMissedEvents).toBe('function');
  });
});

describe('scheduled catalogue refresh example', () => {
  const text = readFileSync(
    fileURLToPath(new URL('../examples/scheduled-backfill/index.ts', import.meta.url)),
    'utf8',
  );
  it('exports the daily refresh and runs it every 24 hours', () => {
    expect(typeof scheduledBackfill.refreshCatalogueDaily).toBe('function');
    expect(text).toContain("schedule: 'every 24 hours'");
  });
  it('builds the display catalogue with the same published metadata keys as the handlers', () => {
    expect(text).toMatch(
      /createFirestoreDisplayCatalogue\(db, \{\s*publicMetadataKeys: PUBLISHED_METADATA_KEYS,?\s*\}\)/,
    );
    expect(text).toContain('const PUBLISHED_METADATA_KEYS: readonly string[] = [];');
  });
  it('logs a warning for a product Stripe does not know, and keeps its cursor', () => {
    expect(text).toMatch(/if \(result\.gone\.length > 0\) \{\s*warn\(/);
    expect(text).toContain("db.collection('kitOps').doc('catalogueRefresh')");
  });
});

describe('example files', () => {
  it('hold no key-shaped value and no real-looking price id', () => {
    for (const file of EXAMPLE_FILES) {
      const text = readFileSync(fileURLToPath(new URL(file, import.meta.url)), 'utf8');
      expect(text, file).not.toMatch(/\b(sk|rk|pk)_(test|live)_[A-Za-z0-9]/);
      expect(text, file).not.toMatch(/whsec_[A-Za-z0-9]/);
      for (const id of text.match(/price_[A-Za-z0-9_]+/g) ?? []) {
        expect(id.startsWith('price_REPLACE_ME'), `${file}: ${id}`).toBe(true);
      }
    }
  });
});

describe('scheduled backfill example: the signing secrets', () => {
  // The secret may hold several signing secrets (during a rotation), so the example must pass a list, as the webhook does.
  const text = readFileSync(
    fileURLToPath(new URL('../examples/scheduled-backfill/index.ts', import.meta.url)),
    'utf8',
  );
  it('splits the secret into a list before it reaches the event processor', () => {
    expect(text.replace(/\s+/g, '')).toContain(
      'endpointSecret:webhookSecret.value().split(/[\\s,]+/).filter(Boolean)',
    );
  });
});
