import { describe, expect, it } from 'vitest';
import { createFirestoreSubscriptionStore } from '../src/subscriptions/firestore-store.js';
import { createMemorySubscriptionStore } from '../src/subscriptions/memory-store.js';
import { toSnapshot, type RetrievedSubscription } from '../src/subscriptions/stripe-source.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { upsert } from './support/upsert.js';

const FAILED_AT = 1_801_000_000;

const base: RetrievedSubscription = {
  id: 'sub_test_attention',
  status: 'active',
  livemode: false,
  cancel_at_period_end: false,
  metadata: { firebaseUid: 'user_1' },
  customer: 'cus_test_attention',
  items: {
    data: [{ current_period_end: 1_802_000_000, price: { id: 'price_test_1' }, quantity: 1 }],
  },
};

const attention = (over: Record<string, unknown> = {}): RetrievedSubscription => ({
  ...base,
  collection_details: {
    requires_attention: {
      reason: 'failed_invoice_finalization',
      failed_invoice_finalization: { invoice: 'in_test_failed', failed_at: FAILED_AT },
      ...over,
    },
  },
});

describe('the attention state of a fetched subscription', () => {
  it('is kept with the reason, the invoice id and the failure time while an invoice cannot be finalized', () => {
    expect(toSnapshot(attention()).requiresAttention).toEqual({
      reason: 'failed_invoice_finalization',
      invoiceId: 'in_test_failed',
      failedAt: FAILED_AT,
    });
  });

  it('reads an expanded invoice by its id', () => {
    const snap = toSnapshot(
      attention({
        failed_invoice_finalization: { invoice: { id: 'in_test_expanded' }, failed_at: FAILED_AT },
      }),
    );
    expect(snap.requiresAttention?.invoiceId).toBe('in_test_expanded');
  });

  it('is null when Stripe has cleared it, when the details are null and when they are absent', () => {
    expect(
      toSnapshot({ ...base, collection_details: { requires_attention: null } }).requiresAttention,
    ).toBeNull();
    expect(toSnapshot({ ...base, collection_details: null }).requiresAttention).toBeNull();
    expect(toSnapshot(base).requiresAttention).toBeNull();
  });

  it('keeps the reason with a null invoice and time when Stripe gives neither, and drops a reason that is not a plain word', () => {
    expect(toSnapshot(attention({ failed_invoice_finalization: null })).requiresAttention).toEqual({
      reason: 'failed_invoice_finalization',
      invoiceId: null,
      failedAt: null,
    });
    expect(toSnapshot(attention({ reason: 'Not a word!' })).requiresAttention).toBeNull();
    expect(toSnapshot(attention({ reason: undefined })).requiresAttention).toBeNull();
  });

  it('does not change the status that is kept', () => {
    expect(toSnapshot(attention()).status).toBe('active');
  });
});

describe.each(['memory', 'firestore'] as const)('the %s subscription store', (kind) => {
  function make() {
    const db = createFakeFirestore();
    const memory = createMemorySubscriptionStore();
    const store = kind === 'memory' ? memory : createFirestoreSubscriptionStore(db);
    const stored = () =>
      (kind === 'memory' ? memory.get(base.id) : db.docs.get(`stripeSubscriptions/${base.id}`)) as
        Record<string, unknown> | undefined;
    return { store, stored };
  }
  const snapshotOf = (sub: RetrievedSubscription) => ({ ...toSnapshot(sub), uid: 'user_1' });

  it('stores the attention state with the failure time as a date, then clears it to null, and stores null when it was never set', async () => {
    const t = make();
    await upsert(t.store, snapshotOf(base), 1_000);
    expect(t.stored()?.['requiresAttention']).toBeNull();
    await upsert(t.store, snapshotOf(attention()), 2_000);
    expect(t.stored()?.['requiresAttention']).toEqual({
      reason: 'failed_invoice_finalization',
      invoiceId: 'in_test_failed',
      failedAt: new Date(FAILED_AT * 1000),
    });
    expect(t.stored()?.['status']).toBe('active');
    await upsert(
      t.store,
      snapshotOf({ ...base, collection_details: { requires_attention: null } }),
      3_000,
    );
    expect(t.stored()?.['requiresAttention']).toBeNull();
  });

  it('stores a null time when Stripe gives none', async () => {
    const t = make();
    await upsert(
      t.store,
      snapshotOf(attention({ failed_invoice_finalization: { invoice: 'in_test_failed' } })),
      1_000,
    );
    expect(t.stored()?.['requiresAttention']).toEqual({
      reason: 'failed_invoice_finalization',
      invoiceId: 'in_test_failed',
      failedAt: null,
    });
  });
});
