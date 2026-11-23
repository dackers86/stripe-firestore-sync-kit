import Stripe from 'stripe';
import { describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { integrationKey, sweepClocks, sweepLeftovers, runId, runLeftovers } from './support.js';

const key = integrationKey();

// Runs after the other files (names sort last, files run one at a time): removes leftovers of interrupted runs that are over an hour old, then checks
// that THIS run left none of its own objects behind. Tagged objects of other runs are only counted in a warning: they are not this run's to remove.
describe.skipIf(key === undefined)('clean-up check', () => {
  it("sweeps old leftovers and finds none of this run's customers or test clocks after the flows", async () => {
    const stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    await sweepLeftovers(stripe);
    await sweepClocks(stripe);
    const left = await runLeftovers(stripe, runId());
    if (left.foreign > 0) {
      console.warn(
        `clean-up check: ${String(left.foreign)} tagged object(s) of other runs are in the account; the hour sweep removes them`,
      );
    }
    expect(left.customers).toEqual([]);
    expect(left.clocks).toEqual([]);
  });
});
