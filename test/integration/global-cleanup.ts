// Runs once around all integration files: after the last one, also after failures, it removes what this run still has in the Stripe test account
// and fails the run when something is left (see run-cleanup.ts).
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import Stripe from 'stripe';
import { markCleaned, recordAccount } from '../../scripts/run-records.mjs';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { RUN_ID_ENV, integrationKey, oldClocks, oldCustomers, runId } from './support.js';
import { currentAccount, describeLeft, removeRun } from './run-cleanup.js';
import { say } from './quiet-reporter.js';

export default async function setup(): Promise<(() => Promise<void>) | undefined> {
  const key = integrationKey();
  if (key === undefined) return undefined;
  // only the command passes the output through the removal of keys, secrets and events
  if (process.env['KIT_IT_FILTERED'] !== '1') {
    throw new Error(
      'Run the integration tests with `npm run test:integration`: a direct Vitest run is refused, because its output is not filtered.',
    );
  }
  // a run without an id from the command gets one here, which the test files inherit
  process.env[RUN_ID_ENV] ??= randomBytes(3).toString('hex');
  const id = runId();
  const since = Math.floor(Date.now() / 1000) - 60;
  const stripe = new Stripe(key, { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
  // recorded before any test file runs: only a key of this account may later mark the run as cleaned
  const root = join(import.meta.dirname, '..', '..');
  const account = await currentAccount(stripe);
  recordAccount(root, id, account);
  if (account === undefined) {
    say('run clean-up: the account id could not be read, so the record of this run will be kept');
  }
  return async () => {
    const old = [...(await oldCustomers(stripe)), ...(await oldClocks(stripe))];
    if (old.length > 0)
      say(`run clean-up: old tagged objects of other runs, left: ${old.join(' ')}`);
    const { acted, left, untagged } = await removeRun(stripe, id, since);
    if (untagged.length > 0) {
      say(`run clean-up: left as they are, without the run tag: ${untagged.join(' ')}`);
    }
    say(`run clean-up: ${String(acted)} object(s) the files left were removed, ended or archived`);
    const rest = describeLeft(left);
    if (rest !== '') {
      say(`run clean-up: still in the account: ${rest}`);
      process.exitCode = 1;
    } else if (!markCleaned(root, id, account)) {
      say('run clean-up: the run could not be matched to its account; its record is kept');
    }
  };
}
