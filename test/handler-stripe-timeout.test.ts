import { beforeEach, describe, expect, it, vi } from 'vitest';
import { STRIPE_API_VERSION } from '../src/checkout/stripe-client.js';
import { createStripeEventsApi } from '../src/backfill/stripe-events.js';
import { createCatalogueStripeClient } from '../src/catalogue/stripe-client.js';
import { createCustomerRecordsStripeClient } from '../src/customers/stripe-client.js';
import { createEntitlementsStripeClient } from '../src/entitlements/stripe-client.js';
import { createInvoiceStripeClient } from '../src/invoices/stripe-client.js';
import { createFlagStripeClient } from '../src/payments/flag-stripe-client.js';
import { createSessionStripeClient } from '../src/payments/session-stripe-client.js';
import { createPaymentStripeClient } from '../src/payments/stripe-client.js';
import { createStripeClient } from '../src/checkout/stripe-client.js';
import { createPaymentSheetStripeClient } from '../src/payment-sheet/stripe-client.js';
import { createSubscriptionSheetStripeClient } from '../src/payment-sheet/subscription-stripe-client.js';
import { createPortalStripeClient } from '../src/portal/stripe-client.js';
import { createStripeSubscriptionSource } from '../src/subscriptions/stripe-source.js';
import { resetSdk, sdk } from './support/fake-stripe-sdk.js';

vi.mock('stripe', async () => ({
  default: (await import('./support/fake-stripe-sdk.js')).FakeStripe,
}));

// Key-shaped values are built at run time so that no file contains one.
const TEST_KEY = 'sk_' + 'test_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';

beforeEach(resetSdk);

const HANDLER_CLIENTS: ReadonlyArray<readonly [string, (key: unknown) => unknown]> = [
  ['catalogue', createCatalogueStripeClient],
  ['customer records', createCustomerRecordsStripeClient],
  ['entitlements', createEntitlementsStripeClient],
  ['invoices', createInvoiceStripeClient],
  ['refund and dispute flags', createFlagStripeClient],
  ['checkout sessions', createSessionStripeClient],
  ['payments', createPaymentStripeClient],
  ['subscriptions', createStripeSubscriptionSource],
  ['checkout', createStripeClient],
  ['portal', createPortalStripeClient],
  ['payment sheet', createPaymentSheetStripeClient],
  ['subscription sheet', createSubscriptionSheetStripeClient],
  ['events (backfill and replay)', createStripeEventsApi],
];

describe('the Stripe clients of the webhook handlers', () => {
  it.each(HANDLER_CLIENTS)(
    'the %s client gives each try 10 seconds, with the pinned version and two retries',
    (_name, create) => {
      create(TEST_KEY);
      expect(sdk.constructed.length).toBeGreaterThan(0);
      for (const [key, options] of sdk.constructed) {
        expect(key).toBe(TEST_KEY);
        expect(options).toEqual({
          apiVersion: STRIPE_API_VERSION,
          maxNetworkRetries: 2,
          timeout: 10_000,
        });
      }
    },
  );
});
