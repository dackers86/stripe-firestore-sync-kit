import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { createFeedbackWorld, UID } from './support/event-feedback-world.js';

const root = fileURLToPath(new URL('..', import.meta.url));

/**
 * Every call of the kit that changes something at Stripe, with the files that make it and the events Stripe sends because of it
 * (names from https://docs.stripe.com/api/events/types; an empty list means that none of them tells of that change). A new call, or a call in a
 * new place, fails the first test until it is listed here with its events; an event a handler takes must then be fed back below.
 */
const CALLS: Record<string, { files: string[]; events: string[] }> = {
  'customers.create': {
    files: [
      'checkout/create-session.ts',
      'checkout/stripe-client.ts',
      'payment-sheet/stripe-client.ts',
      'payment-sheet/subscription-stripe-client.ts',
    ],
    events: ['customer.created'],
  },
  'customers.update': {
    files: [
      'checkout/stripe-client.ts',
      'payment-sheet/stripe-client.ts',
      'payment-sheet/subscription-stripe-client.ts',
    ],
    events: ['customer.updated'],
  },
  'customers.del': {
    files: ['erasure/erase-user.ts', 'erasure/stripe-client.ts'],
    events: ['customer.deleted', 'customer.subscription.deleted'],
  },
  'checkout.sessions.create': {
    files: ['checkout/create-session.ts', 'checkout/one-session.ts', 'checkout/stripe-client.ts'],
    events: [],
  },
  'checkout.sessions.update': {
    files: [
      'checkout/one-session.ts',
      'checkout/stripe-client.ts',
      'payment-sheet/close-checkout.ts',
    ],
    events: [],
  },
  'checkout.sessions.expire': {
    files: [
      'checkout/one-session.ts',
      'checkout/stripe-client.ts',
      'erasure/end-billing.ts',
      'payment-sheet/close-checkout.ts',
    ],
    events: ['checkout.session.expired'],
  },
  'billingPortal.sessions.create': {
    files: ['portal/create-session.ts', 'portal/stripe-client.ts'],
    events: ['billing_portal.session.created'],
  },
  'ephemeralKeys.create': {
    files: [
      'payment-sheet/create-payment-sheet.ts',
      'payment-sheet/create-subscription-sheet.ts',
      'payment-sheet/stripe-client.ts',
      'payment-sheet/subscription-stripe-client.ts',
    ],
    events: [],
  },
  'paymentIntents.create': {
    files: ['payment-sheet/create-payment-sheet.ts', 'payment-sheet/stripe-client.ts'],
    events: ['payment_intent.created'],
  },
  'subscriptions.create': {
    files: [
      'payment-sheet/create-subscription-sheet.ts',
      'payment-sheet/subscription-stripe-client.ts',
    ],
    events: ['customer.subscription.created', 'invoice.created', 'invoice.finalized'],
  },
  'invoices.voidInvoice': {
    files: ['checkout/stripe-client.ts'],
    events: ['invoice.voided', 'customer.subscription.updated'],
  },
  'subscriptions.cancel': {
    files: [
      'erasure/end-billing.ts',
      'erasure/stripe-client.ts',
      'payment-sheet/subscription-stripe-client.ts',
    ],
    events: ['customer.subscription.deleted'],
  },
  'subscriptionSchedules.cancel': {
    files: ['erasure/end-billing.ts', 'erasure/stripe-client.ts'],
    events: ['subscription_schedule.canceled', 'customer.subscription.deleted'],
  },
};

const MUTATION =
  /\b(billingPortal\s*\.\s*sessions|checkout\s*\.\s*sessions|subscriptionSchedules|subscriptions|customers|paymentIntents|ephemeralKeys|setupIntents|invoices|refunds|products|prices|webhookEndpoints|paymentMethods)\s*\??\.\s*(create(?!Preview)\w*|update\w*|del|cancel|expire|confirm|capture|pay|resume|attach|detach|void\w*|finalize\w*|release)\s*\(/g;

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') ? [path] : [];
  });
}

describe('every call that changes Stripe is listed with the events it causes', () => {
  it('finds exactly the listed calls, in the listed files', () => {
    const found = new Map<string, Set<string>>();
    for (const folder of ['src']) {
      for (const file of sources(join(root, folder))) {
        const code = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
        for (const match of code.matchAll(MUTATION)) {
          const call = `${(match[1] as string).replace(/\s/g, '')}.${match[2] as string}`;
          if (!found.has(call)) found.set(call, new Set());
          found.get(call)?.add(relative(join(root, 'src'), file));
        }
      }
    }
    const listed = Object.fromEntries(Object.entries(CALLS).map(([k, v]) => [k, v.files.sort()]));
    expect(Object.fromEntries([...found].map(([k, v]) => [k, [...v].sort()]))).toEqual(listed);
  });

  it('has a scenario below for every listed event that a handler takes', () => {
    const handled = Object.keys(createFeedbackWorld(kit.createMemoryErasedStore()).handlers);
    const listed = new Set(Object.values(CALLS).flatMap((call) => call.events));
    expect([...listed].filter((type) => handled.includes(type)).sort()).toEqual([
      'checkout.session.expired',
      'customer.created',
      'customer.deleted',
      'customer.subscription.created',
      'customer.subscription.deleted',
      'customer.subscription.updated',
      'customer.updated',
      'invoice.finalized',
      'invoice.voided',
    ]);
  });
});

describe('the events of a change the kit made, fed back through the handlers as the guides wire them', () => {
  async function erase(shared: boolean) {
    const erased = kit.createMemoryErasedStore();
    const world = createFeedbackWorld(shared ? erased : false);
    await world.seed();
    expect(world.recordsOfUser().length).toBeGreaterThanOrEqual(6);
    const run = kit.createUserErasure({
      db: world.db,
      store: world.customers,
      erased,
      stripe: world.billing,
      deleteStripeCustomer: true,
    });
    await run({ data: { uid: UID } });
    // Stripe delivers late and more than once: every event of every change arrives again after the run.
    await world.redeliver();
    return world;
  }

  it('erasure: no record of the user comes back from the cancellations, the expiry or the customer deletion', async () => {
    const world = await erase(true);
    expect(world.sent.sort()).toEqual(
      expect.arrayContaining([
        'checkout.session.expired',
        'customer.deleted',
        'customer.subscription.deleted',
        'subscription_schedule.canceled',
      ]),
    );
    expect(world.recordsOfUser()).toEqual([]);
  });

  it('erasure: the same events do write the records again when the handlers do not share the store, so the check can fail', async () => {
    expect((await erase(false)).recordsOfUser()).not.toEqual([]);
  });

  it('a new customer is recorded once, for its own user', async () => {
    const world = createFeedbackWorld(kit.createMemoryErasedStore());
    await world.deliver('customer.created', { id: 'cus_test_1' });
    expect(world.recordsOfUser()).toEqual(['stripeCustomerRecords/cus_test_1']);
  });

  it('a customer the kit gave an email is recorded once, for its own user', async () => {
    const world = createFeedbackWorld(kit.createMemoryErasedStore());
    await world.deliver('customer.updated', { id: 'cus_test_1' });
    expect(world.recordsOfUser()).toEqual(['stripeCustomerRecords/cus_test_1']);
  });

  it('a session the kit expired is stored as expired and makes no payment record', async () => {
    const world = createFeedbackWorld(kit.createMemoryErasedStore());
    await world.billing.checkout.sessions.expire('cs_open_1');
    await world.redeliver();
    expect(world.record('stripeCheckoutSessions/cs_open_1')).toMatchObject({ firebaseUid: UID });
    expect(world.recordsOfUser()).toEqual(['stripeCheckoutSessions/cs_open_1']);
  });

  it('a subscription the kit made is stored as Stripe has it, and a canceled one cannot be put back by an older event', async () => {
    const world = createFeedbackWorld(kit.createMemoryErasedStore());
    await world.deliver('customer.subscription.created', { id: 'sub_test_1' });
    await world.deliver('invoice.finalized', { id: 'in_test_1' });
    expect(world.record('stripeSubscriptions/sub_test_1')).toMatchObject({ status: 'active' });
    await world.billing.subscriptions.cancel('sub_test_1');
    await world.redeliver();
    expect(world.record('stripeSubscriptions/sub_test_1')).toMatchObject({ status: 'canceled' });
  });
});

describe('the events of an invoice the kit voided', () => {
  it('a voided invoice is recorded as Stripe has it, once, for its own user', async () => {
    const world = createFeedbackWorld(kit.createMemoryErasedStore());
    await world.deliver('invoice.voided', { id: 'in_test_1' });
    await world.redeliver();
    expect(world.recordsOfUser().filter((path) => path.includes('in_test_1'))).toHaveLength(1);
    await world.deliver('customer.subscription.updated', { id: 'sub_test_1' });
    await world.redeliver();
    expect(world.record('stripeSubscriptions/sub_test_1')).toBeDefined();
  });
});
