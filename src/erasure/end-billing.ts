/**
 * Ends what can still bill a user's customer, before the user's records go: open Checkout Sessions are expired, subscription schedules that have not
 * ended are canceled and so is every subscription that has not ended, at once, with no final invoice and no proration. None of this can be undone.
 * One failed call does not stop the others; the lists are read again afterwards, and anything still there rejects, so that the caller keeps what a
 * retry needs. A repeat finds nothing to end. For a customer that is deleted already, Stripe lists the subscriptions only, and they are still read:
 * Stripe's page speaks of active subscriptions being canceled by a deletion, so nothing is taken for granted about the others.
 */
import { isMissing } from '../catalogue/stripe-client.js';
import type { BillingStripeClient, ErasureStripeClient } from './types.js';

/** What was ended for one or more customers. */
export interface BillingEnded {
  readonly sessionsExpired: number;
  readonly schedulesCanceled: number;
  readonly subscriptionsCanceled: number;
}

export const NOTHING_ENDED: BillingEnded = {
  sessionsExpired: 0,
  schedulesCanceled: 0,
  subscriptionsCanceled: 0,
};

/** A subscription in one of these states is over; in any other, `incomplete`, `paused` and `unpaid` among them, it is canceled. */
const OVER = new Set(['canceled', 'incomplete_expired']);
/** The states in which Stripe lets a schedule be canceled: the others are over. */
const SCHEDULED = new Set(['not_started', 'active']);

/** Throws a TypeError, which names the way out, for a client that cannot end billing, so that nothing is ever erased without it by mistake. */
export function assertBillingClient(stripe: unknown): asserts stripe is BillingStripeClient {
  const given = stripe as Partial<BillingStripeClient> | null | undefined;
  const complete =
    typeof given?.customers?.retrieve === 'function' &&
    typeof given.checkout?.sessions.list === 'function' &&
    typeof given.checkout.sessions.expire === 'function' &&
    typeof given.subscriptionSchedules?.list === 'function' &&
    typeof given.subscriptionSchedules.cancel === 'function' &&
    typeof given.subscriptions?.list === 'function' &&
    typeof given.subscriptions.cancel === 'function';
  if (!complete) {
    throw new TypeError(
      "the user's subscriptions are canceled by default: give stripe (createErasureStripeClient), or set cancelSubscriptions to false and end them yourself",
    );
  }
}

/** The `cancelSubscriptions` option: on unless it is false. */
export function cancelsSubscriptions(value: unknown): boolean {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new TypeError('cancelSubscriptions must be true or false');
  }
  return value !== false;
}

type Read = () => Promise<readonly { readonly id: string }[]>;

/** Ends each one, and answers how many calls worked. A failure is judged by the reading afterwards: it may have ended another way. */
async function end(read: Read, call: (id: string) => Promise<unknown>): Promise<number> {
  let ended = 0;
  // a list that cannot be read now does not keep the other kinds from being ended: it is read again afterwards
  for (const { id } of await read().catch(() => [])) {
    try {
      await call(id);
      ended += 1;
    } catch {
      /* read again afterwards */
    }
  }
  return ended;
}

/** Reads each list again, and rejects when one cannot be read or still holds something. */
async function nothingLeft(...lists: readonly Read[]): Promise<void> {
  for (const read of lists) {
    if ((await read()).length > 0) throw new Error('something can still bill the customer');
  }
}

const openSessions =
  (stripe: Pick<BillingStripeClient, 'checkout'>, customer: string): Read =>
  async () =>
    (await stripe.checkout.sessions.list({ customer })).filter((s) => s.status === 'open');

export async function endBilling(
  stripe: BillingStripeClient,
  customer: string,
): Promise<BillingEnded> {
  // A customer that Stripe does not know (another account, another mode) rejects here.
  const deleted = (await stripe.customers.retrieve(customer)).deleted === true;
  const sessions = openSessions(stripe, customer);
  const schedules = async () =>
    (await stripe.subscriptionSchedules.list({ customer })).filter((s) => SCHEDULED.has(s.status));
  const subscriptions = async () =>
    (await stripe.subscriptions.list({ customer })).filter((s) => !OVER.has(s.status));
  const cancel = (id: string) => stripe.subscriptions.cancel(id);

  if (deleted) {
    const done = { ...NOTHING_ENDED, subscriptionsCanceled: await end(subscriptions, cancel) };
    await nothingLeft(subscriptions);
    return done;
  }
  // Sessions first, so that none can start a subscription after the subscriptions were read; schedules before subscriptions for the same reason.
  const done: BillingEnded = {
    sessionsExpired: await end(sessions, (id) => stripe.checkout.sessions.expire(id)),
    schedulesCanceled: await end(schedules, (id) => stripe.subscriptionSchedules.cancel(id)),
    subscriptionsCanceled: await end(subscriptions, cancel),
  };
  await nothingLeft(sessions, schedules, subscriptions);
  return done;
}

/**
 * Before a customer is deleted: expires its open Checkout Sessions, which a deletion leaves open and which cannot be listed afterwards. Answers how
 * many calls worked. Nothing is done for a client without these calls, nor for a customer that is gone already.
 */
export async function expireBeforeDeletion(
  stripe: ErasureStripeClient,
  customer: string,
): Promise<number> {
  const { checkout } = stripe;
  if (checkout === undefined || stripe.customers.retrieve === undefined) return 0;
  try {
    if ((await stripe.customers.retrieve(customer)).deleted === true) return 0;
  } catch (error) {
    if (isMissing(error)) return 0; // the deletion counts such a customer as deleted
    throw error;
  }
  const sessions = openSessions({ checkout }, customer);
  const expired = await end(sessions, (id) => checkout.sessions.expire(id));
  await nothingLeft(sessions);
  return expired;
}
