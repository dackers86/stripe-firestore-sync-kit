// Entitlement handlers that overlap, on instances whose clocks differ.
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import type { ActiveEntitlements, CustomerObject } from '../src/entitlements/types.js';
import type { WebhookEvent } from '../src/webhook/handler.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const DOC = 'stripeEntitlements/user_1';
const BASE = 1_800_000_000_000;

const summary: WebhookEvent = {
  id: 'evt_test_1',
  type: kit.ENTITLEMENT_EVENT_TYPE,
  livemode: false,
  data: { object: { customer: 'cus_test_1', livemode: false } },
};

/** Stripe, where the first list call is held on its way back with what it read; `during` runs before it arrives. */
function world() {
  const db = createFakePaymentDb();
  let list: ActiveEntitlements = { lookupKeys: ['old'], truncated: false };
  let customer: CustomerObject = {
    id: 'cus_test_1',
    livemode: false,
    metadata: { firebaseUid: 'user_1' },
  };
  let during: (() => Promise<unknown>) | undefined;
  let lists = 0;
  const stripe = {
    customers: { retrieve: () => Promise.resolve(customer) },
    entitlements: {
      async listActive(): Promise<ActiveEntitlements> {
        lists += 1;
        const seen = list;
        const run = during;
        during = undefined;
        await run?.();
        return seen;
      },
    },
  };
  /** A handler on an instance whose clock is `offset` milliseconds from the others'. */
  const handler = (offset: number, type: string = kit.ENTITLEMENT_EVENT_TYPE) =>
    kit.createEntitlementHandlers({
      erased: false,
      stripe,
      entitlements: kit.createFirestoreEntitlementStore(db),
      now: () => BASE + offset,
    })[type];
  return {
    db,
    handler,
    setList: (keys: string[]) => (list = { lookupKeys: keys, truncated: false }),
    deleteCustomer: () =>
      (customer = { id: 'cus_test_1', livemode: false, deleted: true, metadata: null }),
    during: (run: () => Promise<unknown>) => (during = run),
    lists: () => lists,
  };
}

describe('overlapping entitlement handlers', () => {
  it('keeps the later list when the instance that fetched it has the earlier clock', async () => {
    const w = world();
    await w.handler(5_000)?.(summary); // fetched first, on a clock that is ahead
    w.setList(['new']);
    await w.handler(0)?.(summary); // fetched later, on a clock that is behind
    expect(w.db.docs.get(DOC)?.['features']).toEqual(['new']);
  });

  it('fetches again when the record changed during its fetch, so an older list never replaces a newer one', async () => {
    const w = world();
    w.during(async () => {
      w.setList(['new']);
      await w.handler(0)?.(summary); // starts and finishes while the first list call is on its way back
    });
    await w.handler(5_000)?.(summary); // its first list is older, though its clock is ahead
    expect(w.db.docs.get(DOC)?.['features']).toEqual(['new']);
    expect(w.lists()).toBe(3);
  });

  it('never brings back the features of a customer that was deleted during the fetch', async () => {
    const w = world();
    await w.handler(0)?.(summary);
    w.during(async () => {
      w.deleteCustomer();
      await w.handler(
        0,
        'customer.deleted',
      )?.({
        ...summary,
        id: 'evt_test_2',
        type: 'customer.deleted',
        data: { object: { id: 'cus_test_1' } },
      });
    });
    await w.handler(5_000)?.(summary);
    expect(w.db.docs.get(DOC)).toMatchObject({ features: [], customerDeleted: true });
  });
});
