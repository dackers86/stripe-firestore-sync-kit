import { describe, expect, it } from 'vitest';
import { createCatalogueHandlers } from '../../src/catalogue/handlers.js';
import { createFirestoreCatalogueStore } from '../../src/catalogue/firestore-catalogue-store.js';
import type { PriceObject, ProductObject } from '../../src/catalogue/types.js';
import { createCustomerRecordHandlers } from '../../src/customers/handlers.js';
import { createFirestoreCustomerRecordStore } from '../../src/customers/firestore-record-store.js';
import type { CustomerRecordObject, TaxIdObject } from '../../src/customers/types.js';
import type { CustomerObject } from '../../src/entitlements/types.js';
import { createEntitlementHandlers } from '../../src/entitlements/handlers.js';
import { createFirestoreEntitlementStore } from '../../src/entitlements/firestore-entitlement-store.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createFirestoreEventStore } from '../../src/webhook/firestore-store.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { golden, signedRequest, type GoldenEvent } from '../support/golden.js';
import { FAKE_SECRET } from '../support/sign.js';
import { emulatorDb, uniqueCollection } from './support.js';

const NOW_MS = Date.parse('2026-11-19T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);

const customer = (over: Partial<CustomerRecordObject> = {}): CustomerRecordObject => ({
  id: 'cus_test_0001',
  livemode: false,
  created: 1_798_790_000,
  metadata: { firebaseUid: 'user_test_1' },
  tax_exempt: 'exempt', // Stripe's answer differs from the event body ('none'), to show that the body is never trusted
  ...over,
});
const taxId = (): TaxIdObject => ({
  id: 'txi_test_0001',
  type: 'eu_vat',
  verification_status: 'verified',
});
const product = (active = true): ProductObject => ({
  id: 'prod_test_0001',
  name: 'Stripe says this name',
  active,
  description: null,
  default_price: 'price_test_0001',
  livemode: false,
  created: 1_798_790_000,
});
const price = (active = true): PriceObject => ({
  id: 'price_test_0001',
  product: 'prod_test_0001',
  active,
  currency: 'gbp',
  unit_amount: 1000,
  type: 'recurring',
  recurring: { interval: 'month', interval_count: 1 },
  lookup_key: null,
  livemode: false,
  created: 1_798_790_010,
});

/** What the fake Stripe answers when the kit fetches an object again. Tests change it between deliveries; `null` is an object Stripe no longer has. */
interface World {
  customer: CustomerRecordObject;
  taxIds: TaxIdObject[];
  product: ProductObject | null;
  price: PriceObject | null;
  features: string[];
}

/** The whole path on the emulator with the real handlers: a signed delivery, the webhook handler, the Firestore event record, a fetch from a fake Stripe, and the Firestore documents. */
function rig(world: Partial<World> = {}) {
  const state: World = {
    customer: customer(),
    taxIds: [taxId()],
    product: product(),
    price: price(),
    features: ['zeta_export', 'alpha_reports'],
    ...world,
  };
  const db = emulatorDb();
  const events = uniqueCollection('golden_events');
  const records = uniqueCollection('golden_records');
  const products = uniqueCollection('golden_products');
  const prices = uniqueCollection('golden_prices');
  const entitlements = uniqueCollection('golden_entitlements');
  const calls = { fetches: 0 };
  const count = <T>(value: T): Promise<T> => {
    calls.fetches += 1;
    return Promise.resolve(value);
  };
  const stripe = {
    customers: { retrieve: () => count(state.customer) },
    taxIds: { list: () => count({ data: state.taxIds, hasMore: false }) },
    products: { retrieve: () => count(state.product) },
    prices: { retrieve: () => count(state.price) },
    entitlements: { listActive: () => count({ lookupKeys: state.features, truncated: false }) },
  };
  let tick = 1000;
  const now = () => (tick += 1);
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: createFirestoreEventStore(db, { collection: events }),
    now: () => NOW_MS,
    handlers: composeHandlers(
      createCustomerRecordHandlers({
        erased: false,
        stripe,
        customers: createFirestoreCustomerRecordStore(db, { collection: records }),
        now,
      }),
      createCatalogueHandlers({
        stripe,
        catalogue: createFirestoreCatalogueStore(db, {
          productsCollection: products,
          pricesCollection: prices,
        }),
        now,
      }),
      createEntitlementHandlers({
        erased: false,
        stripe: {
          customers: { retrieve: () => count(state.customer as CustomerObject) },
          entitlements: stripe.entitlements,
        },
        entitlements: createFirestoreEntitlementStore(db, { collection: entitlements }),
        now,
      }),
    ),
  });
  const read = async (collection: string, id: string) =>
    (await db.collection(collection).doc(id).get()).data();
  const size = async (collection: string) => (await db.collection(collection).get()).size;
  return {
    state,
    calls,
    deliver: (event: GoldenEvent) => handle(signedRequest(event, NOW_S)),
    send: (request: Parameters<typeof handle>[0]) => handle(request),
    record: () => read(records, 'cus_test_0001'),
    product: () => read(products, 'prod_test_0001'),
    price: () => read(prices, 'price_test_0001'),
    entitlement: () => read(entitlements, 'user_test_1'),
    documents: async () =>
      (await size(records)) +
      (await size(products)) +
      (await size(prices)) +
      (await size(entitlements)),
    recorded: () => size(events),
    isRecorded: async (id: string) => (await db.collection(events).doc(id).get()).exists,
  };
}

const CUSTOMER_EVENTS = ['customer.created', 'customer.updated'] as const;
const TAX_ID_EVENTS = [
  'customer.tax_id.created',
  'customer.tax_id.updated',
  'customer.tax_id.deleted',
] as const;
const PRODUCT_EVENTS = ['product.created', 'product.updated'] as const;
const PRICE_EVENTS = ['price.created', 'price.updated'] as const;
const ALL_TYPES = [
  ...CUSTOMER_EVENTS,
  'customer.deleted',
  ...TAX_ID_EVENTS,
  ...PRODUCT_EVENTS,
  'product.deleted',
  ...PRICE_EVENTS,
  'price.deleted',
  'entitlements.active_entitlement_summary.updated',
] as const;

describe('customer, catalogue and entitlement golden events replayed on the Firestore emulator', () => {
  it.each(CUSTOMER_EVENTS)(
    '%s stores what Stripe says about the customer, not what the event body says, once',
    async (type) => {
      const r = rig();
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect(await r.record()).toMatchObject({
        firebaseUid: 'user_test_1',
        deleted: false,
        taxExempt: 'exempt',
        created: 1_798_790_000,
        taxIds: [{ id: 'txi_test_0001', type: 'eu_vat', status: 'verified' }],
      });
      expect(await r.documents()).toBe(1);
      expect(await r.recorded()).toBe(1);
    },
  );

  it('customer.deleted marks the stored record deleted and keeps the user id; for a customer the kit never stored it writes nothing', async () => {
    const r = rig();
    await r.deliver(golden('customer.created'));
    r.state.customer = { id: 'cus_test_0001', deleted: true };
    expect((await r.deliver(golden('customer.deleted'))).status).toBe(200);
    expect(await r.record()).toMatchObject({
      deleted: true,
      taxExempt: null,
      firebaseUid: 'user_test_1',
    });

    const never = rig({ customer: { id: 'cus_test_0001', deleted: true } });
    expect((await never.deliver(golden('customer.deleted'))).status).toBe(200);
    expect(await never.documents()).toBe(0);
    expect(await never.recorded()).toBe(1);
  });

  it.each(TAX_ID_EVENTS)(
    '%s replaces the tax ID list of an existing record with the list Stripe has now',
    async (type) => {
      const r = rig({ taxIds: [] });
      await r.deliver(golden('customer.created'));
      expect(await r.record()).toMatchObject({ taxIds: [] });
      r.state.taxIds = type === 'customer.tax_id.deleted' ? [] : [taxId()];
      expect((await r.deliver(golden(type))).status).toBe(200);
      expect(await r.record()).toMatchObject({
        taxIds:
          type === 'customer.tax_id.deleted'
            ? []
            : [{ id: 'txi_test_0001', type: 'eu_vat', status: 'verified' }],
      });
      expect(await r.recorded()).toBe(2);
    },
  );

  it('a tax ID event alone never creates a partial customer record', async () => {
    const r = rig();
    expect((await r.deliver(golden('customer.tax_id.created'))).status).toBe(200);
    expect(await r.documents()).toBe(0);
  });

  it.each(PRODUCT_EVENTS)('%s stores the product Stripe describes, once', async (type) => {
    const r = rig();
    expect((await r.deliver(golden(type))).status).toBe(200);
    expect(await r.product()).toMatchObject({
      name: 'Stripe says this name',
      active: true,
      defaultPriceId: 'price_test_0001',
      deleted: false,
    });
    expect(await r.documents()).toBe(1);
    expect(await r.recorded()).toBe(1);
  });

  it('product.deleted writes a tombstone over the stored product, and a later fetch never brings it back', async () => {
    const r = rig();
    await r.deliver(golden('product.created'));
    r.state.product = null;
    expect((await r.deliver(golden('product.deleted'))).status).toBe(200);
    expect(await r.product()).toMatchObject({ active: false, deleted: true });
    r.state.product = product();
    await r.deliver(golden('product.updated'));
    expect(await r.product()).toMatchObject({ active: false, deleted: true });
  });

  it.each(PRICE_EVENTS)('%s stores the price Stripe describes, once', async (type) => {
    const r = rig();
    expect((await r.deliver(golden(type))).status).toBe(200);
    expect(await r.price()).toMatchObject({
      productId: 'prod_test_0001',
      active: true,
      currency: 'gbp',
      unitAmount: 1000,
      interval: 'month',
      deleted: false,
    });
    expect(await r.documents()).toBe(1);
    expect(await r.recorded()).toBe(1);
  });

  it('price.deleted writes a tombstone over the stored price', async () => {
    const r = rig();
    await r.deliver(golden('price.created'));
    r.state.price = null;
    expect((await r.deliver(golden('price.deleted'))).status).toBe(200);
    expect(await r.price()).toMatchObject({ active: false, deleted: true });
  });

  it('entitlements.active_entitlement_summary.updated stores the sorted lookup keys of the user, and a revoked key disappears', async () => {
    const r = rig();
    const event = golden('entitlements.active_entitlement_summary.updated');
    expect((await r.deliver(event)).status).toBe(200);
    expect(await r.entitlement()).toMatchObject({
      customerId: 'cus_test_0001',
      features: ['alpha_reports', 'zeta_export'],
      truncated: false,
    });
    r.state.features = ['alpha_reports'];
    const again: GoldenEvent = {
      ...event,
      id: 'evt_test_golden_second',
      body: event.body.replace(event.id, 'evt_test_golden_second'),
    };
    expect((await r.deliver(again)).status).toBe(200);
    expect(await r.entitlement()).toMatchObject({ features: ['alpha_reports'] });
    expect(await r.recorded()).toBe(2);
  });

  it('duplicate delivery: the second is answered as a duplicate, changes nothing and fetches nothing again', async () => {
    const r = rig();
    const event = golden('customer.created');
    await r.deliver(event);
    const fetched = r.calls.fetches;
    r.state.customer = customer({ tax_exempt: 'reverse' });
    const second = await r.deliver(event);
    expect(second.status).toBe(200);
    expect(await r.record()).toMatchObject({ taxExempt: 'exempt' });
    expect(r.calls.fetches).toBe(fetched);
    expect(await r.recorded()).toBe(1);
  });

  it('bad signatures: a wrong secret, a tampered body, an old signing time and a missing header are refused with nothing fetched, written or recorded', async () => {
    const r = rig();
    for (const type of ALL_TYPES) {
      const event = golden(type);
      const good = signedRequest(event, NOW_S);
      for (const request of [
        signedRequest(event, NOW_S, `${FAKE_SECRET}x`),
        { ...good, rawBody: event.body.replace('_test_', '_test_x') },
        signedRequest(event, NOW_S - 100_000),
        { ...good, headers: {} },
      ]) {
        expect((await r.send(request)).status, type).toBe(400);
      }
    }
    expect(r.calls.fetches).toBe(0);
    expect(await r.documents()).toBe(0);
    expect(await r.recorded()).toBe(0);
    const event = golden('customer.created');
    expect((await r.send(signedRequest(event, NOW_S))).status).toBe(200);
    expect(await r.isRecorded(event.id)).toBe(true);
  });

  it('delivers every one of the 13 types with a 200 and records each once', async () => {
    const r = rig();
    await r.deliver(golden('customer.created'));
    for (const type of ALL_TYPES) expect((await r.deliver(golden(type))).status, type).toBe(200);
    expect(await r.recorded()).toBe(ALL_TYPES.length);
  });
});
