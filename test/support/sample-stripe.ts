// The `stripe` package as the samples see it in the emulator tests: every call answers at once with a small made-up object in test mode, and
// its name is kept. It never touches a network.
export const calls: string[] = [];

/** The Checkout sessions made so far, which Stripe lists back. */
const sessions: unknown[] = [];

export function resetStripe(): void {
  calls.length = 0;
  sessions.length = 0;
}

const page = { object: 'list', data: [], has_more: false };
const now = (): number => Math.floor(Date.now() / 1000);

const ANSWERS: Record<string, unknown> = {
  'customers.create': { id: 'cus_sample1', livemode: false },
  'customers.retrieve': { id: 'cus_sample1', livemode: false, metadata: {} },
  'checkout.sessions.create': {
    id: 'cs_test_sample1',
    url: 'https://checkout.stripe.com/c/pay/cs_test_sample1',
    status: 'open',
    livemode: false,
    created: 1,
  },
  'billingPortal.sessions.create': {
    url: 'https://billing.stripe.com/p/session/sample1',
    livemode: false,
  },
  'paymentIntents.create': {
    id: 'pi_sample1',
    client_secret: 'pi_sample1_secret_sample',
    livemode: false,
    status: 'requires_payment_method',
  },
  'ephemeralKeys.create': { secret: 'ek_test_sample1', livemode: false },
  'prices.retrieve': {
    id: 'price_123',
    active: true,
    livemode: false,
    type: 'one_time',
    unit_amount: 100,
    currency: 'gbp',
    recurring: null,
    product: 'prod_sample1',
  },
};

function resource(path: string): unknown {
  return new Proxy(() => undefined, {
    get: (_target, name) =>
      typeof name !== 'string' || name === 'then'
        ? undefined
        : resource(path ? `${path}.${name}` : name),
    apply: (_target, _self, args: unknown[]) => {
      calls.push(path);
      let answer = ANSWERS[path] ?? (path.endsWith('.list') ? page : { livemode: false });
      if (path === 'events.retrieve') {
        // an event of a type with no handler, by the id asked for
        answer = { id: args[0], object: 'event', type: 'some.future.event', livemode: false };
      }
      if (path === 'checkout.sessions.create') {
        const sent = args[0] as { metadata?: unknown };
        answer = { ...answer, metadata: sent.metadata ?? {}, created: now() };
        sessions.push(answer);
      }
      const all = path === 'checkout.sessions.list' ? sessions : [];
      return Object.assign(Promise.resolve(answer), {
        autoPagingToArray: () => Promise.resolve([...all]),
      });
    },
  });
}

/** Used as `new Stripe(key, options)`. */
export function SampleStripe(): object {
  return resource('') as object;
}
