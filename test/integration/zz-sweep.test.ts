import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { integrationKey, runId, runLeftovers } from './support.js';

const key = integrationKey();

// Runs after the other files (names sort last, files run one at a time): lists leftovers of other runs that are over an hour old, and checks
// that THIS run left none of its own objects behind. Objects of other runs are only listed or counted: they are not this run's to remove.
describe.skipIf(key === undefined)('clean-up check', () => {
  it("lists old leftovers of other runs and finds none of this run's customers or test clocks after the flows", async () => {
    const stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    const left = await runLeftovers(stripe, runId());
    // the report of the command belongs to the main process alone
    expect(process.env['KIT_IT_REPORT']).toBeUndefined();
    expect(left.customers).toEqual([]);
    expect(left.clocks).toEqual([]);
  });
});
