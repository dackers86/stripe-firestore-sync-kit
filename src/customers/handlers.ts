import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type {
  CustomerRecordState,
  CustomerRecordStore,
  CustomerRecordsStripeClient,
} from './types.js';

export interface CustomerRecordHandlersInput {
  readonly stripe: CustomerRecordsStripeClient;
  readonly customers: CustomerRecordStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const USER_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;
const TAX_EXEMPT = new Set(['none', 'exempt', 'reverse']);

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handlers for customer records, to be passed as `handlers` to the webhook handler: `customer.created`, `customer.updated` and
 * `customer.deleted`. They are off unless created and passed in.
 *
 * An event only says which customer changed. The handler fetches the customer from Stripe again and writes what Stripe says now, never what the
 * event body says. The user id comes from the customer's `firebaseUid` metadata (written by the checkout function and the Auth handler). Only the
 * user id, the tax-exempt setting, the deleted flag and times are kept: no email, name, phone, address or other metadata. A deleted customer is
 * marked deleted on its stored record and never brought back; one the kit never stored is skipped. A customer with no user id, a live-mode
 * object and one that is not the customer the event named are skipped with a code and nothing is written.
 */
export function createCustomerRecordHandlers(
  input: CustomerRecordHandlersInput,
): Record<string, EventHandler> {
  if (
    typeof (input.stripe as Partial<CustomerRecordsStripeClient> | undefined)?.customers
      ?.retrieve !== 'function'
  ) {
    throw new TypeError('stripe must provide customers.retrieve');
  }
  const store = input.customers as Partial<CustomerRecordStore> | undefined;
  if (typeof store?.apply !== 'function' || typeof store.markDeleted !== 'function') {
    throw new TypeError('customers must provide apply and markDeleted');
  }
  const now = input.now ?? Date.now;

  const handler: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
    const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
    const customer = await input.stripe.customers.retrieve(id);
    if (customer.livemode === true) return { skipped: 'live_object' };
    if (customer.id !== id) return { skipped: 'object_mismatch' };
    if (customer.deleted === true) {
      const result = await input.customers.markDeleted(id, observedAt);
      return result === 'absent' ? { skipped: 'unknown_customer' } : undefined;
    }
    const uid = (customer.metadata as Partial<Record<string, string>> | null | undefined)?.[
      'firebaseUid'
    ];
    if (typeof uid !== 'string' || !USER_ID.test(uid)) return { skipped: 'no_user_id' };
    const taxExempt = customer.tax_exempt;
    const state: CustomerRecordState = {
      firebaseUid: uid,
      deleted: false,
      taxExempt:
        typeof taxExempt === 'string' && TAX_EXEMPT.has(taxExempt)
          ? (taxExempt as CustomerRecordState['taxExempt'])
          : null,
      created: customer.created ?? 0,
      observedAt,
    };
    await input.customers.apply(id, state);
    return undefined;
  };
  return { 'customer.created': handler, 'customer.updated': handler, 'customer.deleted': handler };
}
