import { orGone } from '../webhook/gone.js';
import { checkedCustomerMetadata } from './extra-metadata.js';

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
 * client cannot fetch a customer.
 */
export function ownCustomerCheck(
  stripe: CustomerLookup,
  setting: unknown,
): ((customerId: string | null | undefined) => Promise<boolean>) | undefined {
  const own = checkedCustomerMetadata(setting);
  const required = Object.entries(own ?? {});
  if (required.length === 0) return undefined;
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
    return (
      typeof metadata === 'object' &&
      metadata !== null &&
      required.every(([key, value]) => Object.hasOwn(metadata, key) && metadata[key] === value)
    );
  };
}
