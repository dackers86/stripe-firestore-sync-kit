// What one integration run left in the Stripe account, and its removal. An object belongs to a run when a metadata value, or the name of a test
// clock, holds the run's tag. Stripe's API deletes customers, test clocks and webhook endpoints, and a product that has no price; a Checkout
// Session is expired, an unfinished PaymentIntent canceled and a price, or a product with prices, archived. Everything else stays.
import type Stripe from 'stripe';

/** The ids of the run's objects that can still be removed, ended or archived, by kind. */
export interface RunObjects {
  readonly sessions: string[];
  readonly intents: string[];
  readonly endpoints: string[];
  readonly clocks: string[];
  readonly customers: string[];
  readonly prices: string[];
  readonly products: string[];
}

const OPEN_INTENT = new Set([
  'requires_payment_method',
  'requires_confirmation',
  'requires_action',
  'requires_capture',
]);
const MAX = 10_000;

interface Tagged {
  readonly id: string;
  readonly metadata?: Readonly<Record<string, string>> | null;
}

const all = <T>(list: { autoPagingToArray(options: { limit: number }): Promise<T[]> }) =>
  list.autoPagingToArray({ limit: MAX });

/** Lists what the run with this id left among the objects made since `sinceS` (seconds). */
export async function runObjects(stripe: Stripe, id: string, sinceS: number): Promise<RunObjects> {
  const mark = `kit-it-${id}`;
  const mine = (object: Tagged): boolean =>
    Object.values(object.metadata ?? {}).some((value) => value.includes(mark));
  const created = { gte: sinceS };
  const ids = (objects: readonly Tagged[]) => objects.filter(mine).map((object) => object.id);
  return {
    sessions: ids(
      await all(stripe.checkout.sessions.list({ created, status: 'open', limit: 100 })),
    ),
    intents: ids(
      (await all(stripe.paymentIntents.list({ created, limit: 100 }))).filter((intent) =>
        OPEN_INTENT.has(intent.status),
      ),
    ),
    endpoints: ids(await all(stripe.webhookEndpoints.list({ limit: 100 }))),
    clocks: (await all(stripe.testHelpers.testClocks.list({ limit: 100 })))
      .filter((clock) => clock.name?.startsWith(mark) === true)
      .map((clock) => clock.id),
    customers: ids(await all(stripe.customers.list({ created, limit: 100 }))),
    prices: ids(await all(stripe.prices.list({ created, active: true, limit: 100 }))),
    products: ids(await all(stripe.products.list({ created, active: true, limit: 100 }))),
  };
}

/**
 * Removes, ends or archives what the run left, then lists again. Resolves how many objects were acted on and what is still there; a step that fails
 * does not stop the others.
 */
export async function removeRun(
  stripe: Stripe,
  id: string,
  sinceS: number,
): Promise<{ acted: number; left: RunObjects }> {
  const found = await runObjects(stripe, id, sinceS);
  let acted = 0;
  const each = async (ids: readonly string[], step: (one: string) => Promise<unknown>) => {
    for (const one of ids) {
      try {
        await step(one);
        acted += 1;
      } catch {
        /* listed again below, and reported if it is still there */
      }
    }
  };
  await each(found.sessions, (one) => stripe.checkout.sessions.expire(one));
  await each(found.intents, (one) => stripe.paymentIntents.cancel(one));
  await each(found.endpoints, (one) => stripe.webhookEndpoints.del(one));
  await each(found.clocks, (one) => stripe.testHelpers.testClocks.del(one));
  // a test clock takes its customers with it
  await each(found.customers, (one) => stripe.customers.del(one));
  await each(found.prices, (one) => stripe.prices.update(one, { active: false }));
  await each(found.products, async (one) => {
    try {
      await stripe.products.del(one);
    } catch {
      await stripe.products.update(one, { active: false }); // it has prices
    }
  });
  return { acted, left: await runObjects(stripe, id, sinceS) };
}

/** `kind id id; kind id` for what is still there, or an empty text. */
export const describeLeft = (left: RunObjects): string =>
  Object.entries(left)
    .filter(([, ids]) => (ids as string[]).length > 0)
    .map(([kind, ids]) => `${kind} ${(ids as string[]).join(' ')}`)
    .join('; ');
