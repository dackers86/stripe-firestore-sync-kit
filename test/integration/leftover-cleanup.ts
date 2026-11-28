// The global setup of `npm run test:integration:cleanup`: for each recorded run of this checkout that ended without finishing its clean-up, and
// for no other, it removes what carries that run's tag (see run-cleanup.ts) and notes the run as cleaned. Anything without the tag is left.
import { join } from 'node:path';
import Stripe from 'stripe';
import { markCleaned, readRuns, type RecordedRun } from '../../scripts/run-records.mjs';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { describeLeft, removeRun } from './run-cleanup.js';
import { integrationKey } from './support.js';
import { say } from './quiet-reporter.js';

interface Steps {
  readonly remove: (id: string, since: number) => ReturnType<typeof removeRun>;
  readonly mark: (id: string) => unknown;
  readonly say: (line: string) => unknown;
}

/** Cleans the runs that ended with objects left. Resolves false when one of them is not fully cleaned. */
export async function cleanLeftovers(runs: readonly RecordedRun[], steps: Steps): Promise<boolean> {
  let all = true;
  for (const run of runs.filter((one) => !one.cleaned && one.running.length === 0)) {
    try {
      const { acted, left, untagged } = await steps.remove(run.id, run.since);
      if (untagged.length > 0) {
        steps.say(`run ${run.id}: left as they are, without the run tag: ${untagged.join(' ')}`);
      }
      steps.say(`run ${run.id}: ${String(acted)} object(s) removed, ended or archived`);
      const rest = describeLeft(left);
      if (rest === '') steps.mark(run.id);
      else {
        all = false;
        steps.say(`run ${run.id}: still in the account: ${rest}`);
      }
    } catch (error) {
      all = false;
      // the name only: a message of Stripe's can hold a value
      const name = error instanceof Error ? error.constructor.name : 'unknown';
      steps.say(`run ${run.id}: the clean-up failed (${name}); its record is kept`);
    }
  }
  return all;
}

export default async function setup(): Promise<void> {
  const key = integrationKey();
  if (key === undefined) return;
  if (process.env['KIT_IT_FILTERED'] !== '1') {
    throw new Error('Run this with `npm run test:integration:cleanup`.');
  }
  const root = join(import.meta.dirname, '..', '..');
  const stripe = new Stripe(key, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
  const ok = await cleanLeftovers(readRuns(root), {
    remove: (id, since) => removeRun(stripe, id, since),
    mark: (id) => {
      markCleaned(root, id);
    },
    say,
  });
  if (!ok) process.exitCode = 1;
}
