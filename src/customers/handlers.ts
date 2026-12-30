import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import { orGone } from '../webhook/gone.js';
import type {
  TaxIdObject,
  CustomerRecordState,
  CustomerRecordStore,
  CustomerRecordsStripeClient,
  TaxIdsState,
} from './types.js';
import { checkedCustomerMetadata, type CustomerMetadata } from './extra-metadata.js';
import { checkedCustomerMapping, isMappedCustomer, type CustomerMapping } from './own-customer.js';
import { isUserId } from '../user-id.js';
import { retryOnConflict } from '../retry-on-conflict.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';

export interface CustomerRecordHandlersInput {
  readonly stripe: CustomerRecordsStripeClient;
  readonly customers: CustomerRecordStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The same `customerMetadata` that the checkout, payment sheet and Auth functions create customers with. When it is set, an event for a customer that
   * does not carry every entry exactly is skipped as `not_own_customer` and writes nothing, so that two apps on one Stripe account do not record each other's
   * customers (the erasure treats a record that names the user as proof). Records that were stored before the setting are not removed.
   */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional, off by default; it adds to `customerMetadata` and does nothing without it. The user-to-customer mapping this deployment keeps (the store the
   * checkout functions use; only its `get` is called). With it, a customer without the `customerMetadata` entries still counts as this deployment's own when the
   * mapping holds that exact customer for the user id in the customer's own metadata. Only the mapping is read, never a stored customer record. Use it for
   * customers made before `customerMetadata` was set.
   */
  readonly customerMapping?: CustomerMapping;
}

const CUSTOMER_ID = /^cus_[A-Za-z0-9_]{1,200}$/;
const TAX_EXEMPT = new Set(['none', 'exempt', 'reverse']);
const TAX_ID = /^txi_[A-Za-z0-9_]{1,200}$/;
const TAX_ID_TYPE = /^[a-z0-9_]{1,40}$/;
const TAX_ID_STATUS = new Set(['pending', 'verified', 'unverified', 'unavailable']);

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/** The tax ID list as the kit keeps it: id, a plain type and a known status of each, sorted by id. Nothing else of a tax ID is read. */
function taxIdsStateOf(
  uid: string,
  listed: { readonly data: readonly TaxIdObject[]; readonly hasMore: boolean },
  observedAt: number,
): TaxIdsState {
  return {
    firebaseUid: uid,
    taxIds: listed.data
      .filter((taxId) => TAX_ID.test(taxId.id))
      .map((taxId) => ({
        id: taxId.id,
        type: TAX_ID_TYPE.test(taxId.type) ? taxId.type : 'unknown',
        status:
          taxId.verification_status !== null && TAX_ID_STATUS.has(taxId.verification_status)
            ? (taxId.verification_status as 'pending' | 'verified' | 'unverified' | 'unavailable')
            : null,
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
    taxIdsTruncated: listed.hasMore,
    taxIdsObservedAt: observedAt,
  };
}

function customerIdOfTaxId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  if (typeof object !== 'object' || object === null) return undefined;
  const customer = (object as { customer?: unknown }).customer;
  return typeof customer === 'object' && customer !== null
    ? (customer as { id?: unknown }).id
    : customer;
}

/**
 * The handlers for customer records, to be passed as `handlers` to the webhook handler: `customer.created`, `customer.updated` and
 * `customer.deleted`. They are off unless created and passed in.
 *
 * An event only says which customer changed. The handler fetches the customer from Stripe again and writes what Stripe says now, never what the
 * event body says. The user id comes from the customer's `firebaseUid` metadata (written by the checkout function and the Auth handler). Only the
 * user id, the tax-exempt setting, the deleted flag and times are kept: no email, name, phone, address or other metadata. A deleted customer is
 * marked deleted on its stored record and never brought back; one the kit never stored is skipped. A customer with no user id, an object of
 * another mode and one that is not the customer the event named are skipped with a code and nothing is written.
 *
 * When the Stripe client can list tax IDs (`taxIds.list`), `customer.created` and `customer.updated` also list the customer's tax IDs and write the list
 * with the customer fields in one transaction, so a record never depends on which event arrived first; a failed list answers 500 with nothing written.
 * Every write is checked against the record's revision, read before the fetch, for the customer fields and the tax ID list together: when the record
 * changed meanwhile, the handler fetches again, up to five times, and then the delivery fails and is sent again. A deletion needs no revision.
 * `customer.tax_id.created`, `.updated` and `.deleted` are handled too: such an event names a customer; the handler fetches the customer (for the user
 * id) and its tax IDs again and replaces the record's `taxIds` list with the type and verification status of each, only on a record that exists. The
 * tax ID value, verified name and address are never kept.
 * The list holds at most 100 tax IDs; `taxIdsTruncated` says when there are more.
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
  if (
    typeof store?.revision !== 'function' ||
    typeof store.apply !== 'function' ||
    typeof store.markDeleted !== 'function' ||
    typeof store.applyTaxIds !== 'function'
  ) {
    throw new TypeError('customers must provide revision, apply, markDeleted and applyTaxIds');
  }
  assertErasedChoice(input.erased);
  const own = checkedCustomerMetadata(input.customerMetadata);
  const mapping = checkedCustomerMapping(input.customerMapping);
  /** True when no setting is given, or the customer carries every entry with exactly the same text. */
  const hasEntries = (metadata: unknown): boolean =>
    own === undefined ||
    Object.entries(own).every(
      ([key, value]) =>
        typeof metadata === 'object' &&
        metadata !== null &&
        Object.hasOwn(metadata, key) &&
        (metadata as Record<string, unknown>)[key] === value,
    );
  /** The entries, or else the customer mapping holds this customer for the user id in its metadata (only with the setting). */
  const isOwn = async (metadata: unknown, customerId: string, uid: string): Promise<boolean> =>
    hasEntries(metadata) ||
    (mapping !== undefined && (await isMappedCustomer(mapping, uid, customerId)));
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);
  /** A deleted customer carries no `livemode`: only a value that is there is compared. */
  const refusalOf = (customer: { readonly deleted?: boolean; readonly livemode?: unknown }) =>
    customer.deleted === true && customer.livemode === undefined
      ? undefined
      : modeRefusal(customer.livemode, mode);
  const listTaxIds = input.stripe.taxIds?.list.bind(input.stripe.taxIds);

  const handler: EventHandler = async (event) => {
    const id = objectId(event);
    if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
    const answer = await retryOnConflict(async () => {
      const expected = await input.customers.revision(id); // read before the fetch: the write is accepted only on this revision
      const observedAt = now();
      const customer = await orGone(() => input.stripe.customers.retrieve(id));
      if (customer === undefined) return { skipped: 'customer_gone' } as const; // Stripe no longer has it: nothing to retry
      const refused = refusalOf(customer);
      if (refused !== undefined) return { skipped: refused } as const;
      if (customer.id !== id) return { skipped: 'object_mismatch' } as const;
      if (customer.deleted === true) {
        const result = await input.customers.markDeleted(id, observedAt);
        return result === 'absent' ? ({ skipped: 'unknown_customer' } as const) : ('done' as const);
      }
      const uid = (customer.metadata as Partial<Record<string, string>> | null | undefined)?.[
        'firebaseUid'
      ];
      if (!isUserId(uid)) return { skipped: 'no_user_id' } as const;
      if (!(await isOwn(customer.metadata, id, uid)))
        return { skipped: 'not_own_customer' } as const;
      if (await isErased(input.erased, uid)) return { skipped: 'user_erased' } as const;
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
      const listed = listTaxIds === undefined ? undefined : await orGone(() => listTaxIds(id)); // a failed list answers 500 before anything is written
      if (listTaxIds !== undefined && listed === undefined)
        return { skipped: 'customer_gone' } as const; // deleted since the fetch
      return input.customers.apply(
        id,
        state,
        expected,
        listed === undefined ? undefined : taxIdsStateOf(uid, listed, observedAt),
      );
    });
    if (typeof answer === 'object') return answer;
    if (answer === 'written') {
      // The customer may have been deleted since it was read, and the deletion handled while there was no record to mark: look once more.
      const later = await orGone(() => input.stripe.customers.retrieve(id));
      if (later === undefined || (later.deleted === true && later.id === id)) {
        await input.customers.markDeleted(id, now());
      }
    }
    return undefined;
  };
  const handlers: Record<string, EventHandler> = {
    'customer.created': handler,
    'customer.updated': handler,
    'customer.deleted': handler,
  };
  if (listTaxIds !== undefined) {
    const taxIdHandler: EventHandler = async (event) => {
      const id = customerIdOfTaxId(event);
      if (typeof id !== 'string' || !CUSTOMER_ID.test(id)) return { skipped: 'no_customer_id' };
      const answer = await retryOnConflict(async () => {
        const expected = await input.customers.revision(id);
        const observedAt = now();
        const customer = await orGone(() => input.stripe.customers.retrieve(id));
        if (customer === undefined) return { skipped: 'customer_gone' } as const;
        const refused = refusalOf(customer);
        if (refused !== undefined) return { skipped: refused } as const;
        if (customer.id !== id) return { skipped: 'object_mismatch' } as const;
        if (customer.deleted === true) return { skipped: 'customer_deleted' } as const;
        const uid = (customer.metadata as Partial<Record<string, string>> | null | undefined)?.[
          'firebaseUid'
        ];
        if (!isUserId(uid)) return { skipped: 'no_user_id' } as const;
        if (!(await isOwn(customer.metadata, id, uid)))
          return { skipped: 'not_own_customer' } as const;
        if (await isErased(input.erased, uid)) return { skipped: 'user_erased' } as const;
        const listed = await orGone(() => listTaxIds(id));
        if (listed === undefined) return { skipped: 'customer_gone' } as const;
        return input.customers.applyTaxIds(id, taxIdsStateOf(uid, listed, observedAt), expected);
      });
      if (typeof answer === 'object') return answer;
      return answer === 'absent' ? { skipped: 'unknown_customer' } : undefined;
    };
    handlers['customer.tax_id.created'] = taxIdHandler;
    handlers['customer.tax_id.updated'] = taxIdHandler;
    handlers['customer.tax_id.deleted'] = taxIdHandler;
  }
  return withModeOnHandlers(mode, handlers);
}
