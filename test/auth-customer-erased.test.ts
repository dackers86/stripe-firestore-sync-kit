import { describe, expect, it } from 'vitest';
import { createCustomerOnUserCreated } from '../src/auth/customer-on-user-created.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createMemoryErasedStore } from '../src/erasure/erased-memory-store.js';
import type { ErasedUserStore } from '../src/erasure/erased-types.js';
import { createFakeStripe } from './support/fake-stripe.js';

const created = (uid: string) => ({ id: 'evt-1', data: { uid } });

describe('a user created with the id of an erased user is served again', () => {
  it('clears the mark of that id before it makes the customer, and leaves other marks alone', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark('user_1');
    await erased.mark('user_2');
    const fake = createFakeStripe();
    const onCreated = createCustomerOnUserCreated({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      erased,
    });
    await onCreated(created('user_1'));
    expect(await erased.isErased('user_1')).toBe(false);
    expect(await erased.isErased('user_2')).toBe(true);
    expect(fake.customerCalls).toHaveLength(1);
  });

  it('works without the store, as before, and does nothing for an unusable id', async () => {
    const erased = createMemoryErasedStore();
    await erased.mark('a\u0000b');
    const onCreated = createCustomerOnUserCreated({
      stripe: createFakeStripe().client,
      store: createMemoryCustomerStore(),
      erased,
    });
    await onCreated(created('a\u0000b'));
    expect(await erased.isErased('a\u0000b')).toBe(true);
    const plain = createCustomerOnUserCreated({
      stripe: createFakeStripe().client,
      store: createMemoryCustomerStore(),
    });
    await expect(plain(created('user_1'))).resolves.toBeUndefined();
  });

  it('rejects, so the event can be delivered again, when the mark cannot be cleared', async () => {
    const broken: ErasedUserStore = {
      isErased: () => Promise.resolve(true),
      mark: () => Promise.resolve(),
      clear: () => Promise.reject(new Error('store down')),
    };
    const fake = createFakeStripe();
    const onCreated = createCustomerOnUserCreated({
      stripe: fake.client,
      store: createMemoryCustomerStore(),
      erased: broken,
    });
    await expect(onCreated(created('user_1'))).rejects.toThrow('store down');
    expect(fake.customerCalls).toHaveLength(0);
  });

  it('refuses a marker store that cannot clear', () => {
    expect(() =>
      createCustomerOnUserCreated({
        stripe: createFakeStripe().client,
        store: createMemoryCustomerStore(),
        erased: {} as never,
      }),
    ).toThrow(TypeError);
  });
});
