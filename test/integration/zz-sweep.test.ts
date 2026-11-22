import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import {
  integrationKey,
  sweepClocks,
  sweepLeftovers,
  taggedClocks,
  taggedCustomers,
} from './support.js';

const key = integrationKey();

// Runs after the other files (names sort last, files run one at a time): removes leftovers of interrupted runs, then checks that the
// runs of this suite left no tagged customer behind.
describe.skipIf(key === undefined)('clean-up check', () => {
  it('sweeps old leftovers and finds no tagged customer or test clock after the flows', async () => {
    const stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    await sweepLeftovers(stripe);
    await sweepClocks(stripe);
    expect((await taggedCustomers(stripe)).map((c) => c.id)).toEqual([]);
    expect((await taggedClocks(stripe)).map((c) => c.id)).toEqual([]);
  });
});
