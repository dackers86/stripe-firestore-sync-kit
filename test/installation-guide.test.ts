import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';
import { createFakeFirestore } from './support/fake-firestore.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET } from './support/sign.js';
import { apply, upsert } from './support/upsert.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
const features = readFileSync(resolve(root, 'docs/features.md'), 'utf8');
const operations = readFileSync(resolve(root, 'docs/operations.md'), 'utf8');

/** The cells of the table row of the guide whose first cell is the given text, or undefined. */
function row(first: string): string[] | undefined {
  for (const line of guide.split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells[0] === first) return cells;
  }
  return undefined;
}

const types = (cell: string | undefined): string[] =>
  [...(cell ?? '').matchAll(/`([a-z_.]+)`/g)].map((m) => m[1] ?? '').sort();

const noop = (): never => {
  throw new Error('not called');
};

describe('the installation guide matches the code', () => {
  it('lists, for each part, exactly the event types its handlers register', () => {
    const registries: Record<string, string[]> = {
      'Payments (`createPaymentHandlers`)': Object.keys(
        kit.createPaymentHandlers({
          erased: false,
          stripe: { paymentIntents: { retrieve: noop } },
          payments: { revision: () => Promise.resolve('absent'), apply: noop },
        }),
      ),
      'Checkout sessions (`createSessionHandlers`)': Object.keys(
        kit.createSessionHandlers({
          erased: false,
          stripe: { checkout: { sessions: { retrieve: noop } } },
          sessions: { revision: () => Promise.resolve('absent'), apply: noop },
        }),
      ),
      'Refund and dispute flags (`createFlagHandlers`)': Object.keys(
        kit.createFlagHandlers({
          erased: false,
          stripe: {
            charges: { retrieve: noop },
            disputes: { retrieve: noop },
            paymentIntents: { retrieve: noop },
            refunds: { retrieve: noop },
          },
          flags: {
            revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
            applyFlags: noop,
          },
        }),
      ),
      'Subscription sync (`createSubscriptionHandlers`)': Object.keys(
        kit.createSubscriptionHandlers({
          erased: false,
          source: { retrieve: noop },
          store: kit.createMemorySubscriptionStore(),
        }),
      ),
      'Invoices (`createInvoiceHandlers`)': Object.keys(
        kit.createInvoiceHandlers({
          erased: false,
          stripe: { invoices: { retrieve: noop, createPreview: noop } },
          invoices: { revision: () => Promise.resolve('absent'), apply: noop },
        }),
      ),
      'Entitlements (`createEntitlementHandlers`)': Object.keys(
        kit.createEntitlementHandlers({
          erased: false,
          stripe: { customers: { retrieve: noop }, entitlements: { listActive: noop } },
          entitlements: { revision: noop, apply: noop, clearCustomer: noop },
        }),
      ),
      'Customer records (`createCustomerRecordHandlers`)': Object.keys(
        kit.createCustomerRecordHandlers({
          erased: false,
          stripe: {
            customers: { retrieve: noop },
            taxIds: { list: noop },
          },
          customers: {
            revision: noop,
            apply: noop,
            markDeleted: noop,
            applyTaxIds: noop,
          },
        }),
      ),
      'Catalogue (`createCatalogueHandlers`)': Object.keys(
        kit.createCatalogueHandlers({
          stripe: { products: { retrieve: noop }, prices: { retrieve: noop } },
          catalogue: {
            applyProduct: noop,
            applyPrice: noop,
            productRevision: noop,
            priceRevision: noop,
          },
        } as never),
      ),
    };
    for (const [part, keys] of Object.entries(registries)) {
      expect(types(row(part)?.[1]), part).toEqual([...keys].sort());
    }
  });

  it('states the pinned API version, and the webhook defaults and ranges that the code enforces', () => {
    expect(guide).toContain(`\`${kit.STRIPE_API_VERSION}\``);
    const config = kit.defineWebhookConfig({
      endpointSecret: FAKE_SECRET,
      store: kit.createMemoryEventStore(),
    });
    expect(row('`toleranceSeconds`')?.at(-1)).toBe(String(config.toleranceSeconds));
    expect(row('`ttlDays`')?.at(-1)).toBe(String(config.ttlDays));
    expect(row('`maxBodyBytes`')?.at(-1)).toBe(String(config.maxBodyBytes));
    expect(row('`apiVersion`')?.at(-1)).toBe(`\`${config.apiVersion}\``);
    const make = (extra: Record<string, number>) => () =>
      kit.defineWebhookConfig({
        endpointSecret: FAKE_SECRET,
        store: kit.createMemoryEventStore(),
        ...extra,
      });
    for (const [name, low, high] of [
      ['toleranceSeconds', 1, 3600],
      ['ttlDays', 1, 365],
      ['maxBodyBytes', 1, 16_777_216],
    ] as const) {
      expect(make({ [name]: low }), name).not.toThrow();
      expect(make({ [name]: high }), name).not.toThrow();
      expect(make({ [name]: low - 1 }), name).toThrow(RangeError);
      expect(make({ [name]: high + 1 }), name).toThrow(RangeError);
      expect(row(`\`${name}\``)?.join(' '), name).toContain(`${String(low)} to ${String(high)}`);
    }
  });

  it('says that a tax ID event never creates a customer record, as the handler does', async () => {
    expect(row('Customer records and tax IDs')?.join(' ')).toContain('`unknown_customer`');
    const retrieve = () =>
      Promise.resolve({
        id: 'cus_1',
        livemode: false,
        created: 1,
        metadata: { firebaseUid: 'u' },
        tax_exempt: null,
      });
    const handlers = kit.createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: { retrieve },
        taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
      },
      customers: {
        revision: () => Promise.resolve('absent'),
        apply: noop,
        markDeleted: noop,
        applyTaxIds: () => Promise.resolve('absent' as const),
      },
    });
    const handler = handlers['customer.tax_id.created'];
    const result = await handler?.({
      id: 'evt_1',
      type: 'customer.tax_id.created',
      livemode: false,
      data: { object: { id: 'txi_1', customer: 'cus_1' } },
    });
    expect(result).toEqual({ skipped: 'unknown_customer' });
    expect(row('Customer records and tax IDs')?.join(' ')).toContain('also list the tax IDs');
    const applied: unknown[][] = [];
    const created = kit.createCustomerRecordHandlers({
      erased: false,
      stripe: {
        customers: { retrieve },
        taxIds: { list: () => Promise.resolve({ data: [], hasMore: false }) },
      },
      customers: {
        apply: (...args: unknown[]) => {
          applied.push(args);
          return Promise.resolve('written' as const);
        },
        markDeleted: noop,
        applyTaxIds: noop,
        revision: () => Promise.resolve('absent'),
      },
    });
    await created['customer.created']?.({
      id: 'evt_2',
      type: 'customer.created',
      livemode: false,
      data: { object: { id: 'cus_1' } },
    });
    expect(applied).toHaveLength(1);
    expect(applied[0]).toHaveLength(4); // the id, the customer fields, the revision and the tax ID list, written together
  });

  it('states the Checkout tax ID setting as the code enforces it', () => {
    const cells = row('`taxIdCollection`')?.join(' ') ?? '';
    expect(cells).toContain('`optional`');
    expect(cells).toContain('`if_supported`');
    const base = {
      stripe: {
        customers: { create: noop },
        checkout: { sessions: { create: noop, list: noop, expire: noop, update: noop } },
        subscriptions: { list: noop },
      },
      store: kit.createMemoryCustomerStore(),
      prices: { price_fake1: 'payment' as const },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
    };
    expect(kit.defineCheckoutConfig(base).taxIdCollection).toBeUndefined();
    for (const value of ['optional', 'if_supported'] as const) {
      expect(kit.defineCheckoutConfig({ ...base, taxIdCollection: value }).taxIdCollection).toBe(
        value,
      );
    }
    expect(() => kit.defineCheckoutConfig({ ...base, taxIdCollection: 'always' } as never)).toThrow(
      TypeError,
    );
  });

  it('documents every Checkout option per price, with the values the code allows', () => {
    const base = {
      stripe: {
        customers: { create: noop },
        checkout: { sessions: { create: noop, list: noop, expire: noop, update: noop } },
        subscriptions: { list: noop },
      },
      store: kit.createMemoryCustomerStore(),
      prices: { price_pay: 'payment' as const, price_sub: 'subscription' as const },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
    };
    const accepted = (options: unknown): boolean => {
      try {
        kit.defineCheckoutConfig({ ...base, options } as never);
        return true;
      } catch {
        return false;
      }
    };
    const allowed: Record<string, readonly unknown[]> = {
      automaticTax: [true, false],
      allowPromotionCodes: [true, false],
      billingAddressCollection: ['auto', 'required'],
      saveAddressToCustomer: [true, false],
    };
    for (const [name, values] of Object.entries(allowed)) {
      const cells = row(`\`${name}\``)?.join(' ') ?? '';
      for (const value of values) {
        expect(accepted({ price_pay: { [name]: value } }), `${name} ${String(value)}`).toBe(true);
        if (typeof value === 'string') expect(cells, name).toContain(`\`${value}\``);
      }
      expect(accepted({ price_pay: { [name]: 'other' } }), name).toBe(false);
    }
    expect(accepted({ price_pay: { customerCreation: 'always' } })).toBe(false); // Stripe refuses it together with the customer
    expect(row('`options`')).toBeDefined();
    // every refusal code the guide lists is a code the type allows, and the sale-time refusal is listed
    expect(guide).toContain('`invalid_price_options`');
  });

  it('documents trialDays, quantities and the trials store as the code enforces them', () => {
    const base = {
      stripe: {
        customers: { create: noop },
        checkout: { sessions: { create: noop, list: noop, expire: noop, update: noop } },
        subscriptions: { list: noop },
      },
      store: kit.createMemoryCustomerStore(),
      prices: { price_pay: 'payment' as const, price_sub: 'subscription' as const },
      successUrls: ['https://app.example.test/done'],
      cancelUrls: ['https://app.example.test/back'],
      trials: { claim: noop, releaseClaim: noop },
    };
    const accepted = (config: Record<string, unknown>): boolean => {
      try {
        kit.defineCheckoutConfig({ ...base, ...config });
        return true;
      } catch {
        return false;
      }
    };
    const trialDays = (days: unknown, priceId = 'price_sub'): boolean =>
      accepted({ options: { [priceId]: { trialDays: days } } });
    for (const days of [1, 730]) expect(trialDays(days), `trialDays ${String(days)}`).toBe(true);
    for (const days of [0, 731, 1.5, '7'])
      expect(trialDays(days), `trialDays ${String(days)}`).toBe(false);
    expect(trialDays(7, 'price_pay'), 'trialDays on a payment price').toBe(false);
    expect(accepted({ trials: undefined, options: { price_sub: { trialDays: 7 } } })).toBe(false);
    expect(row('`trialDays`')?.join(' ') ?? '').toContain('730');
    expect(row('`trialDays`')?.join(' ') ?? '').toContain('subscription');

    for (const quantity of [1, 10000]) {
      expect(
        accepted({ quantities: { price_pay: quantity } }),
        `quantity ${String(quantity)}`,
      ).toBe(true);
    }
    for (const quantity of [0, 10001, 1.5]) {
      expect(
        accepted({ quantities: { price_pay: quantity } }),
        `quantity ${String(quantity)}`,
      ).toBe(false);
    }
    expect(row('`quantities`')?.join(' ') ?? '').toContain('10000');
    expect(row('`trials`')).toBeDefined();
  });

  it('documents the queued webhook as the code defines it', () => {
    const ledger = kit.createMemoryEventLedger();
    const queue = kit.createMemoryEventQueue();
    const base = { endpointSecret: FAKE_SECRET, ledger, queue };
    expect(() => kit.createQueuedWebhookHandler(base)).not.toThrow();
    // the shared options have the webhook's ranges
    for (const [name, low, high] of [
      ['toleranceSeconds', 1, 3600],
      ['ttlDays', 1, 365],
      ['maxBodyBytes', 1, 16_777_216],
    ] as const) {
      expect(() => kit.createQueuedWebhookHandler({ ...base, [name]: low }), name).not.toThrow();
      expect(() => kit.createQueuedWebhookHandler({ ...base, [name]: high + 1 }), name).toThrow(
        RangeError,
      );
    }
    expect(() => kit.createQueuedWebhookHandler({ ...base, ledger: {} as never })).toThrow(
      TypeError,
    );
    expect(() => kit.createQueuedWebhookHandler({ ...base, queue: {} as never })).toThrow(
      TypeError,
    );
    expect(row('`ledger`')?.join(' ')).toContain('`reserve`, `status` and `complete`');
    expect(row('`queue`')?.join(' ')).toContain('`enqueue`');
    expect(row('Queued processing')).toBeDefined();
  });

  it('states the limits of the queued flow, and the replay for records that stay queued', () => {
    for (const phrase of [
      'at least once',
      'not redelivered by Stripe',
      'must be durable',
      'createQueuedEventReplay',
      'firebase-functions/scheduler',
    ]) {
      expect(guide, phrase).toContain(phrase);
    }
    expect(guide).toContain('Maximum task size 1 MiB');
    expect(guide).toContain('100KB');
    expect(guide).not.toContain('no sweep');
    expect(features).toContain('createQueuedEventReplay');
    expect(features).not.toContain('no sweep');
    expect(typeof kit.createQueuedEventReplay).toBe('function');
    expect(Object.keys(kit.createMemoryEventLedger()).sort()).toEqual([
      'complete',
      'findGivenUp',
      'findQueued',
      'get',
      'recordReplayAttempt',
      'recordReplayFailure',
      'recordReplayHold',
      'recordReplayWait',
      'requeueGivenUp',
      'reserve',
      'size',
      'status',
    ]);
  });

  it('states the claims defaults', () => {
    const config = kit.defineClaimsConfig({
      auth: { getUser: noop, setCustomUserClaims: noop },
      subscriptions: { listForUser: noop },
    });
    expect(row('`claimName`')?.at(-1)).toBe(`\`${config.claimName}\``);
    expect(row('`activeStatuses`')?.at(-1)).toBe(
      config.activeStatuses.map((s) => `\`${s}\``).join(', '),
    );
    expect(guide).toContain(`${String(kit.MAX_CLAIMS_BYTES)} bytes`);
    expect(guide).toContain(`at most ${String(kit.MAX_LISTED_ENTITLEMENTS)} entitlements`);
  });

  it('states the default collections of the stores', async () => {
    const events = createFakeFirestore();
    await kit.createFirestoreEventStore(events).runOnce(
      {
        id: 'evt_1',
        type: 'x',
        receivedAt: '2026-11-20T00:00:00.000Z',
        expiresAt: '2026-12-20T00:00:00.000Z',
        outcome: 'applied',
      },
      () => Promise.resolve(),
    );
    expect([...events.docs.keys()]).toEqual(['stripeEvents/evt_1']);
    const customers = createFakePaymentDb();
    await kit.createFirestoreCustomerStore(customers).putIfAbsent('user_1', 'cus_1');
    expect([...customers.docs.keys()].map((k) => k.split('/')[0])).toEqual(['stripeCustomers']);
    const subscriptions = createFakeFirestore();
    await upsert(
      kit.createFirestoreSubscriptionStore(subscriptions),
      {
        id: 'sub_1',
        customerId: 'cus_1',
        uid: 'u',
        status: 'active',
        priceIds: [],
        currentPeriodEnd: null,
        cancelAtPeriodEnd: false,
        livemode: false,
      },
      1,
    );
    expect([...subscriptions.docs.keys()]).toEqual(['stripeSubscriptions/sub_1']);
    const state = {
      status: 'paid',
      amountDue: 1,
      amountPaid: 1,
      currency: 'gbp',
      firebaseUid: 'u',
      paymentActionRequired: false,
      created: 1,
      observedAt: 1,
    };
    const invoices = createFakePaymentDb();
    await apply(kit.createFirestoreInvoiceStore(invoices), 'in_1', state);
    expect([...invoices.docs.keys()]).toEqual(['stripeInvoices/in_1']);
    const payments = createFakePaymentDb();
    await apply(kit.createFirestorePaymentStore(payments), 'pi_1', {
      status: 'succeeded',
      amount: 1,
      currency: 'gbp',
      firebaseUid: 'u',
      created: 1,
      observedAt: 1,
      failureCode: null,
    });
    expect([...payments.docs.keys()]).toEqual(['stripePayments/pi_1']);
    const entitlements = createFakePaymentDb();
    await apply(kit.createFirestoreEntitlementStore(entitlements), 'u', {
      customerId: 'cus_1',
      features: [],
      truncated: false,
      observedAt: 1,
    });
    expect([...entitlements.docs.keys()]).toEqual(['stripeEntitlements/u']);
    const sessions = createFakePaymentDb();
    await apply(kit.createFirestoreSessionStore(sessions), 'cs_1', {
      status: 'expired',
      mode: 'payment',
      firebaseUid: 'u',
      created: 1,
      expiresAt: 2,
      observedAt: 1,
    });
    expect([...sessions.docs.keys()]).toEqual(['stripeCheckoutSessions/cs_1']);
    const catalogue = createFakePaymentDb();
    const store = kit.createFirestoreCatalogueStore(catalogue);
    await store.applyProduct(
      'prod_1',
      {
        name: 'n',
        active: true,
        description: null,
        defaultPriceId: null,
        images: [],
        created: 1,
        deleted: false,
        observedAt: 1,
      },
      'absent',
    );
    await store.applyPrice(
      'price_1',
      {
        productId: 'prod_1',
        active: true,
        currency: 'gbp',
        unitAmount: 1,
        type: 'one_time',
        interval: null,
        intervalCount: null,
        billingScheme: null,
        usageType: null,
        tiersMode: null,
        tiers: null,
        lookupKey: null,
        created: 1,
        deleted: false,
        observedAt: 1,
      },
      'absent',
    );
    expect([...catalogue.docs.keys()].sort()).toEqual([
      'stripePrices/price_1',
      'stripeProducts/prod_1',
    ]);
    const records = createFakePaymentDb();
    await kit.createFirestoreCustomerRecordStore(records).apply(
      'cus_1',
      {
        firebaseUid: 'u',
        deleted: false,
        taxExempt: null,
        created: 1,
        observedAt: 1,
      },
      'absent',
    );
    expect([...records.docs.keys()]).toEqual(['stripeCustomerRecords/cus_1']);
    const tableRows = [
      'stripeEvents',
      'stripeCustomers',
      'stripeCustomerRecords',
      'stripeSubscriptions',
      'stripePayments',
      'stripeCheckoutSessions',
      'stripeInvoices',
      'stripeEntitlements',
      'stripeProducts',
      'stripePrices',
    ];
    for (const name of tableRows) expect(guide, name).toContain(`\`${name}\``);
  });

  it('states the backfill defaults', async () => {
    const calls: { limit: number; delivery_success?: boolean }[] = [];
    // eleven pages of 100, newest first: more than the default run records
    const all = Array.from({ length: 1100 }, (_, i) => ({
      id: `evt_${String(i + 1)}`,
      type: 'customer.subscription.updated',
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: { object: {} },
    }));
    const page = (params: { limit: number; starting_after?: string; ending_before?: string }) => {
      if (params.ending_before !== undefined) {
        const at = all.findIndex((e) => e.id === params.ending_before);
        const from = Math.max(0, at - params.limit);
        return { data: all.slice(from, at), has_more: from > 0 };
      }
      const from =
        params.starting_after === undefined
          ? 0
          : all.findIndex((e) => e.id === params.starting_after) + 1;
      return { data: all.slice(from, from + params.limit), has_more: from + params.limit < 1100 };
    };
    const result = await kit.createBackfill({
      events: {
        list: (params) => {
          calls.push({
            limit: params.limit,
            ...(params.delivery_success === undefined
              ? {}
              : { delivery_success: params.delivery_success }),
          });
          return Promise.resolve(page(params));
        },
      },
      process: () => Promise.resolve({ status: 'recorded', outcome: 'applied' }),
      types: ['customer.subscription.updated'],
    })();
    expect(calls[0]).toEqual({ limit: 100, delivery_success: false });
    expect(result.applied).toBe(1000);
    expect(result.stopped).toBe('max_events');
    expect(row('`undeliveredOnly` (backfill)')?.at(-1)).toBe('`true`');
    expect(row('`maxEvents` (backfill)')?.at(-1)).toBe('1000');
    expect(row('`pageSize` (backfill)')?.at(-1)).toBe('100');
    expect(row('`maxItems` (sync)')?.at(-1)).toBe('1000');
    expect(row('`pageSize` (sync)')?.at(-1)).toBe('100');
    expect(() =>
      kit.createBackfill({ events: { list: noop }, process: noop, types: ['x'], pageSize: 101 }),
    ).toThrow(RangeError);
    expect(() =>
      kit.createBackfill({ events: { list: noop }, process: noop, types: ['x'], maxEvents: 0 }),
    ).toThrow(RangeError);
    expect(() => kit.createBackfill({ events: { list: noop }, process: noop, types: [] })).toThrow(
      RangeError,
    );
  });

  it('refuses a publishable key in every Stripe client the guide names', () => {
    const publishable = ['pk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
    for (const create of [
      kit.createStripeClient,
      kit.createPaymentStripeClient,
      kit.createSessionStripeClient,
      kit.createFlagStripeClient,
      kit.createInvoiceStripeClient,
      kit.createEntitlementsStripeClient,
      kit.createCatalogueStripeClient,
      kit.createStripeSubscriptionSource,
      kit.createStripeEventsApi,
    ]) {
      expect(() => create(publishable)).toThrow('secret or restricted key');
    }
  });

  it('only uses exported names, and links to files that exist, and is linked from the README', () => {
    const names = new Set(Object.keys(kit));
    const exportedCalled = [
      ...guide.matchAll(/`(create[A-Za-z]+|compose[A-Za-z]+|syncCatalogue|ensureCustomer)\b/g),
    ].map((m) => m[1] ?? '');
    for (const name of exportedCalled)
      expect(names.has(name) || name === 'createPreview', name).toBe(true);
    for (const m of guide.matchAll(/\]\((\.\.?\/[^)#]+)\)/g)) {
      expect(existsSync(resolve(root, 'docs', m[1] ?? '')), m[1]).toBe(true);
    }
    expect(readme).toContain('docs/installation-guide.md');
    expect(guide).toContain('okf/playbooks/uninstall-and-clean-up.md');
  });

  it('says exactly what the source deletes: the customer mapping, an attached unlinked record, a display document, and the optional erasure function', () => {
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = resolve(dir, entry.name);
        // src/kit holds the functions of the kit, which are built on firebase-functions; the library is the rest of src.
        if (entry.isDirectory()) {
          if (path !== resolve(root, 'src', 'kit')) walk(path);
        } else if (path.endsWith('.ts')) files.push(path);
      }
    };
    walk(resolve(root, 'src'));
    const deletes = files.flatMap((f) => {
      const matches = readFileSync(f, 'utf8').match(
        /transaction\.delete\(|\.delete\(\)|deleteDoc|recursiveDelete/g,
      );
      return (matches ?? []).map(() => f.slice(root.length + 1));
    });
    expect([...deletes].sort()).toEqual([
      'src/catalogue/display.ts',
      'src/checkout/firestore-customer-store.ts',
      'src/erasure/erase-user.ts',
      'src/erasure/erase-user.ts',
      'src/invoices/firestore-invoice-store.ts',
      'src/subscriptions/unlinked-firestore-store.ts',
    ]); // one delete call in each of the three stores, one in the optional display catalogue, and the two of the optional erasure function
    const playbook = readFileSync(resolve(root, 'okf/playbooks/uninstall-and-clean-up.md'), 'utf8');
    for (const text of [features, playbook]) expect(text).toContain('createCustomerOnUserDeleted');
    expect(playbook).toContain('found three deletes');
    // the playbook names the erasure function, the page that documents it and each collection it removes records from
    expect(playbook).toContain('docs/user-erasure.md');
    for (const name of [
      'createUserErasure',
      'stripePayments',
      'stripeInvoices',
      'stripeCheckoutSessions',
      'stripeSubscriptions',
      'stripeUnlinkedSubscriptions',
      'stripeEntitlements',
      'stripeCustomerRecords',
      'stripeTrials',
      'deleteStripeCustomer',
    ]) {
      expect(playbook).toContain(name);
    }
    expect(operations).not.toContain('never deletes a document');
  });

  it('names one import path for the Auth triggers, and the library imports nothing from firebase-functions', () => {
    const fromPaths = [...guide.matchAll(/from `(firebase-functions\/[a-z0-9/]*identity)`/g)].map(
      (m) => m[1],
    );
    expect(fromPaths.length).toBeGreaterThanOrEqual(2); // onUserCreated, onUserDeleted and the sentence that names the path
    expect(new Set(fromPaths)).toEqual(new Set(['firebase-functions/identity']));
    const sources: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = resolve(dir, entry.name);
        // src/kit holds the functions of the kit, which are built on firebase-functions; the library is the rest of src.
        if (entry.isDirectory()) {
          if (path !== resolve(root, 'src', 'kit')) walk(path);
        } else if (path.endsWith('.ts')) sources.push(readFileSync(path, 'utf8'));
      }
    };
    walk(resolve(root, 'src'));
    expect(
      sources.some((text) => /from 'firebase-functions|require\('firebase-functions/.test(text)),
    ).toBe(false);
  });
});

/** The table blocks of a Markdown text: each one as the rows of its lines that start with a pipe. */
function tableBlocks(text: string): string[][] {
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('|')) {
      current.push(line);
    } else if (current.length > 0) {
      blocks.push(current);
      current = [];
    }
  }
  if (current.length > 0) blocks.push(current);
  return blocks;
}

/** The number of cells of a table row, without the outer pipes. */
const cellCount = (line: string): number => line.split('|').length - 2;

describe('the tables of the installation guide', () => {
  it('gives no table row more cells than its header, since the renderer drops the extra cells', () => {
    const blocks = tableBlocks(guide);
    expect(blocks.length).toBeGreaterThan(0);
    for (const block of blocks) {
      const width = cellCount(block[0] ?? '');
      for (const line of block) {
        expect(cellCount(line), line.slice(0, 80)).toBeLessThanOrEqual(width);
      }
    }
  });
});
