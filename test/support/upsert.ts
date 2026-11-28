import type { PaymentFlags, PaymentFlagStore } from '../../src/payments/types.js';
import type {
  UnlinkedStore,
  UnlinkedSubscription,
} from '../../src/subscriptions/unlinked-types.js';
import type { SubscriptionSnapshot, SubscriptionStore } from '../../src/subscriptions/types.js';

/** A write as one handler makes it when no other is at work: it reads the revision, then writes. */
export async function upsert(
  store: SubscriptionStore,
  snapshot: SubscriptionSnapshot & { readonly uid: string },
  fetchedAtMs: number,
) {
  return store.upsert(snapshot, fetchedAtMs, await store.revision(snapshot.id));
}

/** The same for the record of a subscription with no user. */
export async function put(store: UnlinkedStore, record: UnlinkedSubscription) {
  return store.put(record, await store.revision(record.id));
}

/** The same for the payment and Checkout session stores. */
export async function apply<State, Result>(
  store: {
    revision(id: string): Promise<string>;
    apply(id: string, state: State, expected: string): Promise<Result>;
  },
  id: string,
  state: State,
) {
  return store.apply(id, state, await store.revision(id));
}

/** The same for the flags on a payment or invoice document. */
export async function applyFlags(store: PaymentFlagStore, id: string, flags: PaymentFlags) {
  return store.applyFlags(id, flags, await store.revision(id));
}
