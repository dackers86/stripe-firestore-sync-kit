import { orGone } from '../webhook/gone.js';
import { checkedCustomerMetadata } from './extra-metadata.js';
import type { CustomerStore } from '../checkout/types.js';
import { isUserId } from '../user-id.js';

/** The part of the user-to-customer mapping the check reads: the customer recorded for a user id. */
export type CustomerMapping = Pick<CustomerStore, 'get'>;

/** Throws a `TypeError` when the setting is given and is not a mapping; answers it, or `undefined` when it is not given. */
export function checkedCustomerMapping(mapping: unknown): CustomerMapping | undefined {
  if (mapping === undefined) return undefined;
  if (!isMapping(mapping)) throw new TypeError('customerMapping must provide get');
  return mapping;
}

function isMapping(value: unknown): value is CustomerMapping {
  return typeof (value as { get?: unknown } | null)?.get === 'function';
}

/** True when the mapping holds exactly this customer for this user id. Nothing else is read: no Stripe call and no customer record. */
export async function isMappedCustomer(
  mapping: CustomerMapping,
  uid: unknown,
  customerId: string,
): Promise<boolean> {
  return isUserId(uid) && (await mapping.get(uid)) === customerId;
}

/** The part of a Stripe client the check needs: the customer, fetched by id. */
export interface CustomerLookup {
  readonly customers?:
    | {
        retrieve(id: string): Promise<{
          readonly id?: string;
          readonly deleted?: boolean;
          readonly metadata?: Readonly<Record<string, string>> | null;
        }>;
      }
    | undefined;
}

/**
 * The `customerMetadata` match the subscription sync uses, for handlers that read an object which names a customer. Without the setting (or with an
 * empty one) it answers `undefined` and no customer is fetched. With it, the answer is a function that fetches the customer again from Stripe and is true only
 * when the customer carries every entry exactly. A missing, gone or deleted customer, and an object with no customer, are not own: a deleted customer has no
 * metadata to check, and these handlers do not hold the customer the way the subscription store does. Throws a `TypeError` for an invalid setting, or when the
 * client cannot fetch a customer. With a `mapping`, a customer without the entries is also own when the mapping holds it for the user id in its metadata.
 */
export function ownCustomerCheck(
  stripe: CustomerLookup,
  setting: unknown,
  mapping?: unknown,
): ((customerId: string | null | undefined) => Promise<boolean>) | undefined {
  const own = checkedCustomerMetadata(setting);
  const required = Object.entries(own ?? {});
  if (required.length === 0) return undefined;
  const mapped = checkedCustomerMapping(mapping);
  const lookup = stripe.customers;
  if (typeof lookup?.retrieve !== 'function') {
    throw new TypeError('stripe must provide customers.retrieve when customerMetadata is set');
  }
  return async (customerId) => {
    if (typeof customerId !== 'string') return false;
    const customer = await orGone(() => lookup.retrieve(customerId));
    if (customer === undefined || customer.deleted === true) return false;
    if (customer.id !== undefined && customer.id !== customerId) return false;
    const metadata = customer.metadata;
    if (
      typeof metadata === 'object' &&
      metadata !== null &&
      required.every(([key, value]) => Object.hasOwn(metadata, key) && metadata[key] === value)
    )
      return true;
    if (mapped === undefined || typeof metadata !== 'object' || metadata === null) return false;
    return isMappedCustomer(
      mapped,
      Object.hasOwn(metadata, 'firebaseUid') ? metadata['firebaseUid'] : undefined,
      customerId,
    );
  };
}
