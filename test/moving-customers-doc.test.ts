import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import { createSubscriptionHandlers } from '../src/subscriptions/sync.js';
import type { SubscriptionSnapshot } from '../src/subscriptions/types.js';
import { setup, snap, subEvent } from './support/unlinked-setup.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const section = guide.slice(
  guide.indexOf('### Moving existing customers'),
  guide.indexOf('## 4. Firestore rules'),
);
const text = section.replace(/\s+/g, ' ');
const script = /```js\n([\s\S]*?)\n```/.exec(section)?.[1] ?? '';

/** A Stripe with customers (metadata) and subscriptions; a subscription's user is read from its customer, as the kit's source does. */
function world(
  subscriptions: SubscriptionSnapshot[],
  customers: Record<string, string | undefined>,
  deleted: string[] = [],
) {
  const t = setup();
  const meta = new Map(Object.entries(customers));
  for (const s of subscriptions) t.stripe.set(s.id, s);
  t.options.source.retrieve = (id) => {
    const s = t.stripe.get(id);
    return Promise.resolve(s === undefined ? null : { ...s, uid: meta.get(s.customerId) });
  };
  const listed: Record<string, unknown>[] = [];
  const updates: string[] = [];
  const stripe = {
    customers: {
      retrieve: (id: string) =>
        Promise.resolve(
          deleted.includes(id)
            ? { id, deleted: true }
            : { id, metadata: { firebaseUid: meta.get(id) } },
        ),
      update: (id: string, p: { metadata: { firebaseUid: string } }) => {
        updates.push(id);
        meta.set(id, p.metadata.firebaseUid);
        return Promise.resolve({});
      },
    },
    subscriptions: {
      list: (params: { customer: string; status?: string }) => {
        listed.push(params);
        return subscriptions
          .filter(
            (s) =>
              s.customerId === params.customer &&
              (params.status === 'all' || s.status !== 'canceled'),
          )
          .map((s) => ({ id: s.id, livemode: false }));
      },
    },
  };
  return { t, meta, stripe, listed, updates };
}

const runWith = (pairs: { uid: string; customerId: string }[], globals: Record<string, unknown>) =>
  runInNewContext(`(async () => {\n${script}\nreturn counts;\n})()`, {
    pairs,
    console: { log: () => undefined },
    ...globals,
  }) as Promise<{ moved: number; stopped: number; subscriptions: number }>;

describe('the guide section on moving existing customers', () => {
  it('names the four steps, the status all list and the email rule', () => {
    expect(text).toContain('Check before you write');
    expect(text).toContain('`store.putIfAbsent(uid, customerId)`');
    expect(text).toContain('`firebaseUid`');
    expect(text).toContain("`status: 'all'`");
    expect(text).toContain('Never match a user to a customer by email address alone');
  });

  it('the script seeds the mapping, sets the user id and loads subscriptions of every status', async () => {
    const w = world(
      [
        snap({ id: 'sub_test_1', customerId: 'cus_test_1' }),
        snap({ id: 'sub_test_2', customerId: 'cus_test_1', status: 'canceled' }),
        snap({ id: 'sub_test_3', customerId: 'cus_test_2', status: 'trialing' }),
      ],
      { cus_test_1: undefined, cus_test_2: undefined },
    );
    const store = createMemoryCustomerStore();
    const counts = await runWith(
      [
        { uid: 'user_1', customerId: 'cus_test_1' },
        { uid: 'user_2', customerId: 'cus_test_2' },
      ],
      { store, erased: createMemoryErasedStore(), stripe: w.stripe, handlers: w.t.sub },
    );
    expect(counts).toEqual({ moved: 2, stopped: 0, subscriptions: 3 });
    expect(await store.get('user_1')).toBe('cus_test_1');
    expect(w.meta.get('cus_test_2')).toBe('user_2');
    expect(w.listed.every((p) => p['status'] === 'all')).toBe(true);
    expect(w.t.store.get('sub_test_2')).toMatchObject({ uid: 'user_1', status: 'canceled' });
    expect(w.t.store.get('sub_test_3')).toMatchObject({ uid: 'user_2', status: 'trialing' });
    expect(w.t.hooked.sort()).toEqual(['sub_test_1', 'sub_test_2', 'sub_test_3']);
  });

  const stopCases = [
    {
      name: 'a customer that names another user',
      customers: { cus_test_1: 'someone_else' } as Record<string, string | undefined>,
      deleted: [] as string[],
      before: undefined as string | undefined,
      erase: false,
      meta: 'someone_else' as string | undefined,
    },
    {
      name: 'a deleted customer',
      customers: { cus_test_1: undefined } as Record<string, string | undefined>,
      deleted: ['cus_test_1'],
      before: undefined,
      erase: false,
      meta: undefined,
    },
    {
      name: 'a user who already has another customer',
      customers: { cus_test_1: undefined } as Record<string, string | undefined>,
      deleted: [],
      before: 'cus_test_9',
      erase: false,
      meta: undefined,
    },
    {
      name: 'an erased user',
      customers: { cus_test_1: undefined } as Record<string, string | undefined>,
      deleted: [],
      before: undefined,
      erase: true,
      meta: undefined,
    },
  ];

  for (const c of stopCases) {
    it(`stops for ${c.name} and writes no mapping, no metadata and no subscription`, async () => {
      const w = world(
        [snap({ id: 'sub_test_1', customerId: 'cus_test_1' })],
        c.customers,
        c.deleted,
      );
      const store = createMemoryCustomerStore();
      if (c.before !== undefined) await store.putIfAbsent('user_1', c.before);
      const erased = createMemoryErasedStore();
      if (c.erase) await erased.mark('user_1');
      const counts = await runWith([{ uid: 'user_1', customerId: 'cus_test_1' }], {
        store,
        erased,
        stripe: w.stripe,
        handlers: w.t.sub,
      });
      expect(counts).toEqual({ moved: 0, stopped: 1, subscriptions: 0 });
      expect(await store.get('user_1')).toBe(c.before);
      expect(w.meta.get('cus_test_1')).toBe(c.meta);
      expect(w.updates).toEqual([]);
      expect(w.t.store.size()).toBe(0);
    });
  }

  it('the way out for a wrong link leaves the user nothing from the wrong customer', async () => {
    expect(text).toContain('`store.remove(uid)`');
    expect(text).toContain('Do not just clear it');
    const w = world(
      [
        snap({ id: 'sub_test_1', customerId: 'cus_test_1' }),
        snap({ id: 'sub_test_2', customerId: 'cus_test_2' }),
      ],
      { cus_test_1: 'user_wrong', cus_test_2: undefined },
    );
    const claims: string[] = [];
    const handlers = createSubscriptionHandlers({
      ...w.t.options,
      afterWrite: (x) => {
        claims.push(`${x.uid}:${x.id}`);
        return Promise.resolve();
      },
    });
    const event = {
      id: 'evt_1',
      type: 'customer.subscription.updated',
      data: { object: { id: 'sub_test_1' } },
    };
    const store = createMemoryCustomerStore();
    await store.putIfAbsent('user_wrong', 'cus_test_1'); // the wrong link made earlier
    await handlers['customer.subscription.updated'](event as never);
    expect(w.t.store.get('sub_test_1')?.uid).toBe('user_wrong');

    // clearing the metadata alone does not undo it: the stored user is kept for the same customer
    w.meta.set('cus_test_1', undefined);
    await handlers['customer.subscription.updated'](event as never);
    expect(w.t.store.get('sub_test_1')?.uid).toBe('user_wrong');

    // the steps: remove the mapping, set the real owner, send the subscription through the handler again
    expect(await store.remove('user_wrong')).toBe(true);
    w.meta.set('cus_test_1', 'user_right');
    claims.length = 0;
    await handlers['customer.subscription.updated'](event as never);
    expect(w.t.store.get('sub_test_1')?.uid).toBe('user_right');
    expect((await w.t.store.listForUser('user_wrong', 10)).subscriptions).toEqual([]);
    expect(claims.sort()).toEqual(['user_right:sub_test_1', 'user_wrong:sub_test_1']);
    expect(await store.get('user_wrong')).toBeUndefined();

    // then the script, for the first user with the right customer
    const counts = await runWith([{ uid: 'user_wrong', customerId: 'cus_test_2' }], {
      store,
      erased: createMemoryErasedStore(),
      stripe: w.stripe,
      handlers,
    });
    expect(counts).toEqual({ moved: 1, stopped: 0, subscriptions: 1 });
    expect(await store.get('user_wrong')).toBe('cus_test_2');
    expect(w.t.store.get('sub_test_2')?.uid).toBe('user_wrong');
  });

  it('tells the script to use the plain Stripe client with the pinned version, and says why the kit client does not work', () => {
    expect(text).toContain(
      'const stripe = new Stripe(testSecretKey, { apiVersion: STRIPE_API_VERSION });',
    );
    expect(text).toContain("The kit's own client (`createStripeClient`) does not work here");
    expect(text).toContain('answers only whether the customer is deleted');
    expect(text).toContain('if the customer comes back without a metadata object');
  });

  it('stops a pair whose customer comes back without a metadata object, and writes nothing', async () => {
    const w = world([snap({ id: 'sub_test_1', customerId: 'cus_test_1' })], {
      cus_test_1: undefined,
    });
    (w.stripe.customers as { retrieve: unknown }).retrieve = (id: string) =>
      Promise.resolve({ id });
    const store = createMemoryCustomerStore();
    const counts = await runWith([{ uid: 'user_1', customerId: 'cus_test_1' }], {
      store,
      erased: createMemoryErasedStore(),
      stripe: w.stripe,
      handlers: w.t.sub,
    });
    expect(counts).toEqual({ moved: 0, stopped: 1, subscriptions: 0 });
    expect(await store.get('user_1')).toBeUndefined();
    expect(w.updates).toEqual([]);
    expect(w.t.store.size()).toBe(0);
  });

  it('for a customer of no user: clearing the id comes first, because a deleted record is written again while Stripe still names the user', async () => {
    expect(text).toContain('If the customer belongs to no user of yours');
    expect(text).toContain('Clear `firebaseUid` on the customer and on each of its subscriptions');
    expect(text).toContain('with an empty string as the value');
    expect(text).toContain('https://docs.stripe.com/metadata');
    expect(text).toContain('Delete every stored subscription document of that customer');
    expect(text).toContain('`customerId` equal to the customer id');
    expect(text).toContain("Remove only the kit's claim from the wrong user");
    expect(text).toContain('Do step 1 first');
    const sub = snap({ id: 'sub_test_1', customerId: 'cus_test_1' });

    // documents deleted, Stripe still names the user: the next event brings the record back
    const stillNamed = setup();
    stillNamed.stripe.set(sub.id, sub);
    stillNamed.links.set('cus_test_1', 'user_wrong');
    await stillNamed.sub['customer.subscription.updated'](subEvent());
    expect(stillNamed.store.get('sub_test_1')).toMatchObject({ uid: 'user_wrong' });

    // documents deleted and the id cleared: the next event stores nothing
    const cleared = setup();
    cleared.stripe.set(sub.id, sub);
    await cleared.sub['customer.subscription.updated'](subEvent());
    expect(cleared.store.size()).toBe(0);
    expect(cleared.hooked).toEqual([]);
  });

  it('is safe to run again: nothing changes the second time', async () => {
    const w = world([snap({ id: 'sub_test_1', customerId: 'cus_test_1' })], {
      cus_test_1: undefined,
    });
    const store = createMemoryCustomerStore();
    const pairs = [{ uid: 'user_1', customerId: 'cus_test_1' }];
    await runWith(pairs, {
      store,
      erased: createMemoryErasedStore(),
      stripe: w.stripe,
      handlers: w.t.sub,
    });
    const first = w.t.store.get('sub_test_1');
    const again = await runWith(pairs, {
      store,
      erased: createMemoryErasedStore(),
      stripe: w.stripe,
      handlers: w.t.sub,
    });
    expect(again).toEqual({ moved: 1, stopped: 0, subscriptions: 1 });
    expect(w.t.store.get('sub_test_1')).toMatchObject({
      uid: first?.uid,
      status: first?.status,
      priceIds: first?.priceIds,
    });
    expect(w.t.store.size()).toBe(1);
  });
});
