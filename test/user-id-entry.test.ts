import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createCustomerOnUserCreated } from '../src/auth/customer-on-user-created.js';
import { createCustomerOnUserDeleted } from '../src/auth/customer-on-user-deleted.js';
import { createCheckoutSession } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createUserErasure } from '../src/erasure/erase-user.js';
import { createPortalSession } from '../src/portal/create-session.js';
import { toSnapshot } from '../src/subscriptions/stripe-source.js';
import { createFakeErasureDb } from './support/fake-erasure-db.js';
import { createFakePortalStripe } from './support/fake-portal-stripe.js';
import { createFakeStripe } from './support/fake-stripe.js';
import { BAD, ERASABLE_ONLY, GOOD } from './support/user-ids.js';

/** For each part of the kit that takes a user id: does it accept this id? */
const PARTS: Record<string, (uid: string) => Promise<boolean>> = {
  async checkout(uid) {
    const fake = createFakeStripe();
    const checkout = createCheckoutSession({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      prices: { price_test_1: 'payment' },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
    });
    return (await checkout({ uid, priceId: 'price_test_1' })).ok;
  },
  async portal(uid) {
    const store = createMemoryCustomerStore();
    await store.putIfAbsent(uid, 'cus_test_1');
    const portal = createPortalSession({
      stripe: createFakePortalStripe().client,
      store,
      returnUrls: ['https://app.example.test/account'],
    });
    return (await portal({ uid })).ok;
  },
  async 'auth user created'(uid) {
    const codes: string[] = [];
    const created = createCustomerOnUserCreated({
      stripe: createFakeStripe().client,
      store: createMemoryCustomerStore(),
      log: (e) => codes.push(e.code),
    });
    await created({ id: 'evt-1', data: { uid } });
    return !codes.includes('invalid_user');
  },
  async 'auth user deleted'(uid) {
    const codes: string[] = [];
    const deleted = createCustomerOnUserDeleted({
      store: createMemoryCustomerStore(),
      cancelSubscriptions: false,
      log: (e) => codes.push(e.code),
    });
    await deleted({ data: { uid } });
    return !codes.includes('invalid_user');
  },
  async erasure(uid) {
    const erase = createUserErasure({
      erased: false,
      db: createFakeErasureDb(),
      store: createMemoryCustomerStore(),
      cancelSubscriptions: false,
    });
    return !('skipped' in (await erase({ data: { uid } })));
  },
  'subscription source'(uid) {
    const snapshot = toSnapshot({
      id: 'sub_test_1',
      customer: 'cus_test_1',
      metadata: { firebaseUid: uid },
      status: 'active',
      items: { data: [] },
      cancel_at_period_end: false,
      livemode: false,
    });
    return Promise.resolve(snapshot.uid !== undefined);
  },
};

describe('the user id rule is defined once', () => {
  it('is defined once: no other source file holds its own user id pattern', () => {
    const root = fileURLToPath(new URL('../src', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith('.ts')) files.push(path);
      }
    };
    walk(root);
    const own = files.filter(
      (f) => !f.endsWith('src/user-id.ts') && /\\p\{C\}|\^__\.\*__\$/.test(readFileSync(f, 'utf8')),
    );
    expect(own).toEqual([]);
  });
});

describe('the entry points give the same answer for a user id', () => {
  for (const [name, accepts] of Object.entries(PARTS)) {
    // Erasure alone also takes ids that are not valid in a document id, so that a record stored under an older rule can still be erased.
    const extra = name === 'erasure' ? ERASABLE_ONLY : [];
    it(`${name}: accepts what the rule accepts and refuses what it refuses`, async () => {
      for (const id of [...GOOD, ...extra])
        expect(await accepts(id), `${name} with ${JSON.stringify(id.slice(0, 20))}`).toBe(true);
      for (const id of BAD.filter((b) => !extra.includes(b)))
        expect(await accepts(id), `${name} with ${JSON.stringify(id.slice(0, 20))}`).toBe(false);
    });
  }
});
