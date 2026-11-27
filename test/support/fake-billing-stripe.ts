// A fake of the Stripe calls that end billing, with the answers Stripe gave in test mode: an ended object cannot be ended again, and the sessions and
// schedules of a deleted or unknown customer cannot be listed. It never touches a network.
import type { BillingStripeClient, ErasureStripeClient } from '../../src/erasure/types.js';

export type Kind = 'session' | 'schedule' | 'subscription';

export interface FakeObject {
  readonly id: string;
  readonly kind: Kind;
  readonly customer: string;
  status: string;
}

const ENDED: Record<Kind, string> = {
  session: 'expired',
  schedule: 'canceled',
  subscription: 'canceled',
};
const ENDABLE: Record<Kind, (status: string) => boolean> = {
  session: (s) => s === 'open',
  schedule: (s) => s === 'not_started' || s === 'active',
  subscription: (s) => s !== 'canceled' && s !== 'incomplete_expired',
};

export function createFakeBillingStripe(
  options: { readonly known?: (id: string) => boolean } = {},
) {
  const objects: FakeObject[] = [];
  const deleted = new Set<string>();
  /** Every call, as `subscription.cancel sub_1` or `session.list cus_1`. */
  const calls: string[] = [];
  /** A call named here (`subscription.cancel`, or with its id) rejects. */
  const failing = new Set<string>();
  /** Runs before a call answers, so that a test can change the account in between. */
  const hooks: { before?: (call: string) => void } = {};

  const call = (name: string, target: string): Promise<void> => {
    const full = `${name} ${target}`;
    calls.push(full);
    hooks.before?.(full);
    return failing.has(name) || failing.has(full)
      ? Promise.reject(new Error('down'))
      : Promise.resolve();
  };
  const unknown = (id: string): boolean => options.known?.(id) === false;
  const noCustomer = () =>
    Object.assign(new Error('No such customer'), { code: 'resource_missing' });
  const list = async (kind: Kind, customer: string) => {
    await call(`${kind}.list`, customer);
    if (unknown(customer) || (kind !== 'subscription' && deleted.has(customer))) throw noCustomer();
    return objects
      .filter((o) => o.kind === kind && o.customer === customer)
      .map((o) => ({ id: o.id, status: o.status }));
  };
  const end = async (kind: Kind, verb: string, id: string) => {
    await call(`${kind}.${verb}`, id);
    const found = objects.find((o) => o.kind === kind && o.id === id);
    if (found === undefined || !ENDABLE[kind](found.status)) throw new Error('cannot be ended');
    found.status = ENDED[kind];
  };

  const client: BillingStripeClient & ErasureStripeClient = {
    customers: {
      async retrieve(id) {
        await call('customer.retrieve', id);
        if (unknown(id)) throw noCustomer();
        return { deleted: deleted.has(id) };
      },
      async del(id) {
        await call('customer.del', id);
        deleted.add(id);
        return { id, deleted: true };
      },
    },
    checkout: {
      sessions: {
        list: ({ customer }) => list('session', customer),
        expire: (id) => end('session', 'expire', id),
      },
    },
    subscriptionSchedules: {
      list: ({ customer }) => list('schedule', customer),
      cancel: (id) => end('schedule', 'cancel', id),
    },
    subscriptions: {
      list: ({ customer }) => list('subscription', customer),
      cancel: (id) => end('subscription', 'cancel', id),
    },
  };
  return {
    client,
    objects,
    deleted,
    calls,
    failing,
    hooks,
    add(kind: Kind, id: string, customer: string, status: string) {
      objects.push({ id, kind, customer, status });
    },
    status: (id: string) => objects.find((o) => o.id === id)?.status,
  };
}
