import { describe, expect, it } from 'vitest';
import { customerIdempotencyKey, ensureCustomer } from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import { createFakeStripe } from './support/fake-stripe.js';

describe('ensureCustomer', () => {
  it('creates a customer with the user id in the metadata and the hashed idempotency key, records the mapping and says it created one', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    const result = await ensureCustomer({ stripe: fake.client, store }, 'user_1');
    expect(result).toEqual({ customerId: expect.stringMatching(/^cus_/) as string, created: true });
    expect(fake.customerCalls).toEqual([
      {
        params: { metadata: { firebaseUid: 'user_1' } },
        idempotencyKey: customerIdempotencyKey('user_1'),
      },
    ]);
    expect(await store.get('user_1')).toBe(result.customerId);
  });

  it('reuses a recorded customer without calling Stripe', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    await store.putIfAbsent('user_1', 'cus_known1');
    expect(await ensureCustomer({ stripe: fake.client, store }, 'user_1')).toEqual({
      customerId: 'cus_known1',
      created: false,
    });
    expect(fake.customerCalls).toEqual([]);
  });

  it('answers the recorded customer, not its own, when another call recorded one first', async () => {
    const fake = createFakeStripe();
    const store = createMemoryCustomerStore();
    const racing = {
      ...store,
      putIfAbsent: async (uid: string, id: string) => {
        await store.putIfAbsent(uid, 'cus_winner1');
        return store.putIfAbsent(uid, id);
      },
    };
    expect(await ensureCustomer({ stripe: fake.client, store: racing }, 'user_1')).toEqual({
      customerId: 'cus_winner1',
      created: false,
    });
  });

  it('looks the stored customer up again when Stripe refuses a call that conflicts with one still running, and throws when there is none', async () => {
    const store = createMemoryCustomerStore();
    const conflicting = createFakeStripe({ failCustomer: new Error('conflict') });
    await store.putIfAbsent('user_1', 'cus_winner1');
    // a stored customer is found before Stripe is asked at all
    expect(await ensureCustomer({ stripe: conflicting.client, store }, 'user_1')).toEqual({
      customerId: 'cus_winner1',
      created: false,
    });
    await expect(
      ensureCustomer({ stripe: conflicting.client, store: createMemoryCustomerStore() }, 'user_2'),
    ).rejects.toThrow('conflict');
  });
});
