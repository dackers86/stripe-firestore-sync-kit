import { describe, expect, it } from 'vitest';
import {
  createCheckoutSession,
  defineCheckoutConfig,
  type CheckoutLogEntry,
} from '../src/checkout/create-session.js';
import { createMemoryCustomerStore } from '../src/checkout/memory-store.js';
import type { PriceCatalogue } from '../src/checkout/types.js';
import { createCatalogueLookup } from '../src/catalogue/lookup.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type { CatalogueStore, PriceState, ProductState } from '../src/catalogue/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { createFakeStripe } from './support/fake-stripe.js';

const ALLOWED = 'price_fakeAllowed1';
const SYNCED_ONCE = 'price_syncedOnce1';
const SYNCED_RECURRING = 'price_syncedRecurring1';
const OK_URL = 'https://app.example.test/checkout/done';
const CANCEL_URL = 'https://app.example.test/checkout/cancelled';
const UID = 'uid-fake-001';

const product = (over: Partial<ProductState> = {}): ProductState => ({
  name: 'Pro',
  active: true,
  description: null,
  defaultPriceId: null,
  images: [],
  created: 1,
  deleted: false,
  observedAt: 1_000,
  ...over,
});
const price = (over: Partial<PriceState> = {}): PriceState => ({
  productId: 'prod_test_1',
  active: true,
  currency: 'eur',
  unitAmount: 1900,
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
  observedAt: 1_000,
  ...over,
});

/** Writes a record with the revision just read, as a handler does. */
const seedProduct = async (
  store: CatalogueStore,
  id: string,
  state: Parameters<CatalogueStore['applyProduct']>[1],
) => store.applyProduct(id, state, await store.productRevision(id));
const seedPrice = async (
  store: CatalogueStore,
  id: string,
  state: Parameters<CatalogueStore['applyPrice']>[1],
) => store.applyPrice(id, state, await store.priceRevision(id));

async function setup(
  options: { prices?: Record<string, 'payment' | 'subscription'>; catalogue?: boolean } = {},
) {
  const db = createFakePaymentDb();
  const real = createFirestoreCatalogueStore(db);
  const reads: string[] = [];
  const spy: CatalogueStore = {
    ...real,
    getPrice: (id) => {
      reads.push(`price:${id}`);
      return real.getPrice(id);
    },
    getProduct: (id) => {
      reads.push(`product:${id}`);
      return real.getProduct(id);
    },
  };
  await seedProduct(real, 'prod_test_1', product());
  await seedPrice(real, SYNCED_ONCE, price());
  await seedPrice(
    real,
    SYNCED_RECURRING,
    price({ type: 'recurring', interval: 'month', intervalCount: 1 }),
  );
  const fake = createFakeStripe();
  const logs: CheckoutLogEntry[] = [];
  const checkout = createCheckoutSession({
    stripe: fake.client,
    store: createMemoryCustomerStore(),
    prices: options.prices ?? { [ALLOWED]: 'payment' },
    successUrls: [OK_URL],
    cancelUrls: [CANCEL_URL],
    log: (e) => logs.push(e),
    ...(options.catalogue === false ? {} : { catalogue: createCatalogueLookup(spy) }),
  });
  return { ...fake, db, real, reads, logs, checkout };
}

describe('Checkout with a synced catalogue', () => {
  it('sells a synced one-time price in payment mode and a synced recurring price in subscription mode, the mode coming from the catalogue', async () => {
    const t = await setup();
    expect(await t.checkout({ uid: UID, priceId: SYNCED_ONCE })).toMatchObject({ ok: true });
    expect(await t.checkout({ uid: UID, priceId: SYNCED_RECURRING })).toMatchObject({ ok: true });
    expect(t.sessionCalls.map((c) => [c.line_items[0]?.price, c.mode])).toEqual([
      [SYNCED_ONCE, 'payment'],
      [SYNCED_RECURRING, 'subscription'],
    ]);
  });

  it('keeps the allowlist working, without reading the catalogue, even for a price the catalogue calls archived', async () => {
    const t = await setup();
    await seedPrice(t.real, ALLOWED, price({ active: false, observedAt: 2_000 }));
    expect(await t.checkout({ uid: UID, priceId: ALLOWED })).toMatchObject({ ok: true });
    expect(t.reads).toEqual([]);
    expect(t.sessionCalls[0]).toMatchObject({ mode: 'payment' });
  });

  it('refuses a price that is in neither the allowlist nor the catalogue, with the same code as before', async () => {
    const t = await setup();
    expect(await t.checkout({ uid: UID, priceId: 'price_unknownOne1' })).toEqual({
      ok: false,
      code: 'price_not_allowed',
    });
    expect(t.sessionCalls).toEqual([]);
    expect(t.logs.at(-1)).toEqual({ code: 'price_not_allowed' });
  });

  it('refuses an archived price, a deleted price, a price of an archived, deleted or missing product, and a price of an unknown type', async () => {
    const t = await setup();
    await seedPrice(t.real, 'price_archived1', price({ active: false }));
    await seedPrice(t.real, 'price_deleted1', { active: false, deleted: true, observedAt: 1_000 });
    await seedProduct(t.real, 'prod_archived', product({ active: false }));
    await seedPrice(t.real, 'price_ofArchived1', price({ productId: 'prod_archived' }));
    await seedProduct(t.real, 'prod_deleted', { active: false, deleted: true, observedAt: 1_000 });
    await seedPrice(t.real, 'price_ofDeleted1', price({ productId: 'prod_deleted' }));
    await seedPrice(t.real, 'price_noProduct1', price({ productId: 'prod_never_synced' }));
    await seedPrice(t.real, 'price_odd1', price({ type: 'metered_thing' }));
    for (const priceId of [
      'price_archived1',
      'price_deleted1',
      'price_ofArchived1',
      'price_ofDeleted1',
      'price_noProduct1',
      'price_odd1',
    ]) {
      expect(await t.checkout({ uid: UID, priceId }), priceId).toEqual({
        ok: false,
        code: 'price_not_allowed',
      });
    }
    expect(t.sessionCalls).toEqual([]);
  });

  it('refuses a document that says both active and deleted', async () => {
    const t = await setup();
    t.db.docs.set('stripePrices/price_contradict1', { ...price(), active: true, deleted: true });
    expect(await t.checkout({ uid: UID, priceId: 'price_contradict1' })).toEqual({
      ok: false,
      code: 'price_not_allowed',
    });
  });

  it('follows the catalogue when a price is archived later, and when it is revived', async () => {
    const t = await setup();
    await seedPrice(t.real, SYNCED_ONCE, price({ active: false, observedAt: 2_000 }));
    expect(await t.checkout({ uid: UID, priceId: SYNCED_ONCE })).toEqual({
      ok: false,
      code: 'price_not_allowed',
    });
    await seedPrice(t.real, SYNCED_ONCE, price({ active: true, observedAt: 3_000 }));
    expect(await t.checkout({ uid: UID, priceId: SYNCED_ONCE })).toMatchObject({ ok: true });
  });

  it('does not read the catalogue for an id that is not shaped like a price id', async () => {
    const t = await setup();
    for (const priceId of ['', 'prod_test_1', 'price_../x', 'price_a/b', 'x'.repeat(300)]) {
      expect(await t.checkout({ uid: UID, priceId }), priceId).toMatchObject({ ok: false });
    }
    expect(t.reads).toEqual([]);
  });

  it('answers upstream_error, and calls Stripe not at all, when the catalogue cannot be read', async () => {
    const t = await setup();
    t.db.failNextCommit = new Error('store down');
    expect(await t.checkout({ uid: UID, priceId: SYNCED_ONCE })).toEqual({
      ok: false,
      code: 'upstream_error',
    });
    expect(t.sessionCalls).toEqual([]);
    expect(t.customerCalls).toEqual([]);
  });

  it('is off unless a catalogue is passed in: without one a synced price is refused and nothing is read', async () => {
    const t = await setup({ catalogue: false });
    expect(await t.checkout({ uid: UID, priceId: SYNCED_ONCE })).toEqual({
      ok: false,
      code: 'price_not_allowed',
    });
    expect(t.reads).toEqual([]);
  });
});

describe('the catalogue option of the checkout config', () => {
  const base = () => ({
    stripe: createFakeStripe().client,
    store: createMemoryCustomerStore(),
    successUrls: [OK_URL],
    cancelUrls: [CANCEL_URL],
  });
  const lookup: PriceCatalogue = { lookup: () => Promise.resolve(undefined) };

  it('allows an empty allowlist only when a catalogue is given', () => {
    expect(() => defineCheckoutConfig({ ...base(), prices: {} })).toThrow(TypeError);
    expect(() => defineCheckoutConfig({ ...base(), prices: {}, catalogue: lookup })).not.toThrow();
  });

  it('refuses a catalogue that cannot look a price up', () => {
    expect(() =>
      defineCheckoutConfig({ ...base(), prices: { [ALLOWED]: 'payment' }, catalogue: {} as never }),
    ).toThrow(TypeError);
  });
});

describe('createCatalogueLookup', () => {
  it('refuses a store that cannot read prices and products', () => {
    expect(() => createCatalogueLookup({} as never)).toThrow(TypeError);
  });
});
