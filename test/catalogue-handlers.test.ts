import { vi, describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookHandler, type LogEntry } from '../src/webhook/handler.js';
import { createCatalogueHandlers } from '../src/catalogue/handlers.js';
import { createFirestoreCatalogueStore } from '../src/catalogue/firestore-catalogue-store.js';
import type {
  CatalogueStore,
  CatalogueStripeClient,
  PriceObject,
  ProductObject,
} from '../src/catalogue/types.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

// These tests drive the rounds by hand, so the random wait between two tries is left out: the tries then follow each other as they did before it.
vi.mock('../src/retry-on-conflict.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/retry-on-conflict.js')>();
  return {
    ...real,
    retryOnConflict: <T>(attempt: () => Promise<T>, attempts?: number) =>
      real.retryOnConflict(attempt, attempts, () => Promise.resolve()),
  };
});

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const PRODUCT_DOC = 'stripeProducts/prod_test_1';
const PRICE_DOC = 'stripePrices/price_test_1';

const product = (over: Partial<ProductObject> = {}): ProductObject => ({
  id: 'prod_test_1',
  name: 'Pro plan',
  active: true,
  description: 'All features',
  default_price: 'price_test_1',
  livemode: false,
  created: 1_798_765_000,
  ...over,
});
const price = (over: Partial<PriceObject> = {}): PriceObject => ({
  id: 'price_test_1',
  product: 'prod_test_1',
  active: true,
  currency: 'eur',
  unit_amount: 1900,
  type: 'recurring',
  recurring: { interval: 'month', interval_count: 1 },
  lookup_key: null,
  livemode: false,
  created: 1_798_765_000,
  ...over,
});

/** A stored document without its revision mark. */
const plain = (data: Record<string, unknown> | undefined) => {
  const rest = { ...data };
  delete rest['revision'];
  return rest;
};

function setup(wrap?: (store: CatalogueStore) => CatalogueStore) {
  const state = {
    product: product() as ProductObject | null | Error,
    price: price() as PriceObject | null | Error,
    hold: [] as Promise<void>[],
    entered: undefined as (() => void) | undefined,
  };
  const calls: string[] = [];
  const answer = async <T>(
    label: string,
    id: string,
    value: T | null | Error,
  ): Promise<T | null> => {
    calls.push(`${label}:${id}`);
    const seen = value; // what Stripe says at the moment of the request
    state.entered?.();
    const hold = state.hold.shift();
    if (hold !== undefined) await hold;
    if (seen instanceof Error) throw seen;
    return seen;
  };
  const stripe: CatalogueStripeClient = {
    products: { retrieve: (id) => answer('product', id, state.product) },
    prices: { retrieve: (id) => answer('price', id, state.price) },
  };
  const clock = { ms: NOW_MS };
  const db = createFakePaymentDb();
  const logs: LogEntry[] = [];
  const events = createMemoryEventStore();
  const handle = createWebhookHandler({
    endpointSecret: FAKE_SECRET,
    store: events,
    handlers: createCatalogueHandlers({
      stripe,
      catalogue: wrap?.(createFirestoreCatalogueStore(db)) ?? createFirestoreCatalogueStore(db),
      now: () => clock.ms,
    }),
    now: () => clock.ms,
    log: (entry) => logs.push(entry),
  });
  const send = (id: string, type: string, object: Record<string, unknown>) => {
    const body = eventBody({ id, type, data: { object } });
    return handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(clock.ms / 1000), body) },
      rawBody: body,
    });
  };
  return { state, calls, db, logs, events, send, clock };
}

describe('product events', () => {
  it('creates a product from the fetched object, not from the event body', async () => {
    const t = setup();
    const response = await t.send('evt_test_p1', 'product.created', {
      id: 'prod_test_1',
      name: 'From the body',
      active: false,
    });
    expect(response).toEqual({ status: 200, body: { received: true, outcome: 'applied' } });
    expect(t.calls).toEqual(['product:prod_test_1']);
    expect(plain(t.db.docs.get(PRODUCT_DOC))).toEqual({
      name: 'Pro plan',
      active: true,
      description: 'All features',
      defaultPriceId: 'price_test_1',
      images: [],
      metadata: null,
      created: 1_798_765_000,
      deleted: false,
      observedAt: NOW_MS,
    });
  });

  it('updates a product and archives it (active false)', async () => {
    const t = setup();
    await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' });
    t.clock.ms += 60_000;
    t.state.product = product({ name: 'Pro plan 2' });
    await t.send('evt_test_p2', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Pro plan 2', active: true });
    t.clock.ms += 60_000;
    t.state.product = product({ name: 'Pro plan 2', active: false });
    await t.send('evt_test_p3', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ active: false, deleted: false });
  });

  it('marks a deleted product as deleted and inactive, keeps its fields and never revives it', async () => {
    const t = setup();
    await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' });
    t.clock.ms += 60_000;
    t.state.product = null;
    await t.send('evt_test_p2', 'product.deleted', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({
      name: 'Pro plan',
      active: false,
      deleted: true,
    });
    t.clock.ms += 60_000;
    t.state.product = product();
    await t.send('evt_test_p3', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ active: false, deleted: true });
  });

  it('writes no tombstone for an update event that Stripe answers with nothing, so a corrected key can still write the product', async () => {
    const t = setup();
    t.state.product = null;
    await t.send('evt_test_p4', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.has(PRODUCT_DOC)).toBe(false);
    t.clock.ms += 60_000;
    t.state.product = product();
    await t.send('evt_test_p5', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({
      name: 'Pro plan',
      active: true,
      deleted: false,
    });
  });

  it('keeps a stored product that an update event finds missing, and does not mark it deleted', async () => {
    const t = setup();
    await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' });
    t.clock.ms += 60_000;
    t.state.product = null;
    await t.send('evt_test_p2', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({
      name: 'Pro plan',
      active: true,
      deleted: false,
    });
  });

  it('writes nothing more for a repeat delivery and does not fetch again', async () => {
    const t = setup();
    await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' });
    expect((await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' })).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(1);
    expect(t.db.transactions).toBe(2); // one to read the revision, one to write
  });

  it('keeps the newer record when a slow older fetch finishes last (out of order)', async () => {
    const t = setup();
    t.state.product = product({ name: 'Old name' });
    let release: () => void = () => undefined;
    t.state.hold = [new Promise<void>((resolve) => (release = resolve))];
    const reached = new Promise<void>((resolve) => (t.state.entered = resolve));
    const first = t.send('evt_test_o1', 'product.updated', { id: 'prod_test_1' });
    await reached;
    t.state.entered = undefined;
    t.state.product = product({ name: 'New name' });
    t.clock.ms += 1000;
    await t.send('evt_test_o2', 'product.updated', { id: 'prod_test_1' });
    release();
    await first;
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({
      name: 'New name',
      observedAt: NOW_MS + 1000,
    });
  });

  it('keeps only plain catalogue text: a long description is cut and control characters are removed', async () => {
    const t = setup();
    t.state.product = product({ name: 'Pro\u0000 plan', description: 'x'.repeat(900) });
    await t.send('evt_test_p1', 'product.created', { id: 'prod_test_1' });
    const doc = t.db.docs.get(PRODUCT_DOC);
    expect(doc?.['name']).toBe('Pro plan');
    expect((doc?.['description'] as string).length).toBeLessThanOrEqual(500);
  });

  it('keeps no metadata value and no other field of the product when no key is listed', async () => {
    const t = setup();
    t.state.product = {
      ...product(),
      metadata: { secret: 'x' },
      images: ['https://example.test/i.png'],
    };
    await t.send('evt_test_p1', 'product.created', {
      id: 'prod_test_1',
      metadata: { secret: 'y' },
    });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ metadata: null });
    expect(Object.keys(t.db.docs.get(PRODUCT_DOC) ?? {}).sort()).toEqual([
      'active',
      'created',
      'defaultPriceId',
      'deleted',
      'description',
      'images',
      'metadata',
      'name',
      'observedAt',
      'revision',
    ]);
  });
});

describe('price events', () => {
  it('creates a price from the fetched object', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'price.created', { id: 'price_test_1', unit_amount: 1 });
    expect(t.calls).toEqual(['price:price_test_1']);
    expect(plain(t.db.docs.get(PRICE_DOC))).toEqual({
      productId: 'prod_test_1',
      active: true,
      currency: 'eur',
      unitAmount: 1900,
      type: 'recurring',
      interval: 'month',
      intervalCount: 1,
      billingScheme: null,
      taxBehavior: null,
      usageType: null,
      currencyOptions: null,
      transformQuantity: null,
      tiersMode: null,
      tiers: null,
      lookupKey: null,
      created: 1_798_765_000,
      deleted: false,
      observedAt: NOW_MS,
    });
  });

  it('stores a one-time price without an interval, and updates and archives a price', async () => {
    const t = setup();
    t.state.price = price({ type: 'one_time', recurring: null });
    await t.send('evt_test_r1', 'price.created', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({
      type: 'one_time',
      interval: null,
      intervalCount: null,
      billingScheme: null,
      usageType: null,
      tiersMode: null,
      tiers: null,
    });
    t.clock.ms += 60_000;
    t.state.price = price({ type: 'one_time', recurring: null, lookup_key: 'pro_once' });
    await t.send('evt_test_r2', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ lookupKey: 'pro_once' });
    t.clock.ms += 60_000;
    t.state.price = price({ type: 'one_time', recurring: null, active: false });
    await t.send('evt_test_r3', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ active: false, deleted: false });
  });

  it('writes no tombstone for a price update event that Stripe answers with nothing, so a corrected key can still write the price', async () => {
    const t = setup();
    t.state.price = null;
    await t.send('evt_test_r4', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.has(PRICE_DOC)).toBe(false);
    t.clock.ms += 60_000;
    t.state.price = price();
    await t.send('evt_test_r5', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ active: true, deleted: false });
  });

  it('marks a deleted price as deleted and inactive and never revives it, even with no earlier record', async () => {
    const t = setup();
    t.state.price = null;
    await t.send('evt_test_r1', 'price.deleted', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ active: false, deleted: true });
    t.clock.ms += 60_000;
    t.state.price = price();
    await t.send('evt_test_r2', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ active: false, deleted: true });
  });

  it('writes nothing more for a repeat, and a later event writes what Stripe says now', async () => {
    const t = setup();
    await t.send('evt_test_r1', 'price.created', { id: 'price_test_1' });
    expect((await t.send('evt_test_r1', 'price.created', { id: 'price_test_1' })).body).toEqual({
      received: true,
      duplicate: true,
    });
    expect(t.calls).toHaveLength(1);
    t.state.price = price({ unit_amount: 2500 });
    await t.send('evt_test_r2', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRICE_DOC)?.['unitAmount']).toBe(2500);
  });

  it('fetches again when another delivery wrote the price while a fetch was in flight', async () => {
    const t = setup();
    t.state.price = price({ unit_amount: 100 });
    let release: () => void = () => undefined;
    t.state.hold = [new Promise<void>((resolve) => (release = resolve))];
    const reached = new Promise<void>((resolve) => (t.state.entered = resolve));
    const first = t.send('evt_test_o1', 'price.updated', { id: 'price_test_1' });
    await reached;
    t.state.entered = undefined;
    t.state.price = price({ unit_amount: 2500 });
    await t.send('evt_test_o2', 'price.updated', { id: 'price_test_1' });
    release();
    expect((await first).status).toBe(200);
    expect(t.calls).toEqual(['price:price_test_1', 'price:price_test_1', 'price:price_test_1']);
    expect(t.db.docs.get(PRICE_DOC)?.['unitAmount']).toBe(2500);
  });
});

describe('both kinds of event', () => {
  it.each([
    ['product.created', 'prod_test_1'],
    ['price.created', 'price_test_1'],
  ])(
    '%s skips a live-mode object, a mismatched object, a bad id and a body with no id, and writes nothing',
    async (type, id) => {
      const live = setup();
      live.state.product = product({ livemode: true });
      live.state.price = price({ livemode: true });
      await live.send('evt_test_l1', type, { id });
      expect(live.logs.at(-1)).toMatchObject({ code: 'skipped', reason: 'live_object' });
      const other = setup();
      other.state.product = product({ id: 'prod_test_other' });
      other.state.price = price({ id: 'price_test_other' });
      await other.send('evt_test_l2', type, { id });
      expect(other.logs.at(-1)).toMatchObject({ reason: 'object_mismatch' });
      const bad = setup();
      await bad.send('evt_test_l3', type, {});
      expect(bad.logs.at(-1)).toMatchObject({ reason: 'no_object_id' });
      await bad.send('evt_test_l4', type, { id: 'cus/test' });
      expect(bad.logs.at(-1)).toMatchObject({
        reason: type.startsWith('price.') ? 'unsupported_id' : 'no_object_id',
      });
      expect(bad.calls).toEqual([]);
      for (const t of [live, other, bad]) expect(t.db.docs.size).toBe(0);
    },
  );

  it('answers 500 and records nothing when a fetch or the write fails, and the retry works', async () => {
    const t = setup();
    t.state.price = new Error('stripe down');
    expect((await t.send('evt_test_f1', 'price.created', { id: 'price_test_1' })).status).toBe(500);
    t.state.price = price();
    t.db.failNextCommit = new Error('store down');
    expect((await t.send('evt_test_f1', 'price.created', { id: 'price_test_1' })).status).toBe(500);
    expect(t.events.size()).toBe(0);
    expect((await t.send('evt_test_f1', 'price.created', { id: 'price_test_1' })).status).toBe(200);
    expect(t.db.docs.get(PRICE_DOC)?.['active']).toBe(true);
  });
});

describe('the revision of a record', () => {
  it('reads a legacy document with no revision field, and the next write adds one', async () => {
    const t = setup();
    t.db.docs.set(PRODUCT_DOC, { name: 'Old', active: false, deleted: false, observedAt: 500 });
    t.db.docs.set(PRICE_DOC, {
      productId: 'prod_test_1',
      active: false,
      deleted: false,
      observedAt: 500,
    });
    await t.send('evt_test_g1', 'product.updated', { id: 'prod_test_1' });
    await t.send('evt_test_g2', 'price.updated', { id: 'price_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Pro plan', active: true });
    expect(typeof t.db.docs.get(PRODUCT_DOC)?.['revision']).toBe('string');
    expect(t.db.docs.get(PRICE_DOC)).toMatchObject({ unitAmount: 1900, active: true });
    expect(typeof t.db.docs.get(PRICE_DOC)?.['revision']).toBe('string');
  });

  it('keeps a legacy deleted record deleted', async () => {
    const t = setup();
    t.db.docs.set(PRODUCT_DOC, { name: 'Old', active: false, deleted: true, observedAt: 500 });
    await t.send('evt_test_g1', 'product.updated', { id: 'prod_test_1' });
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Old', deleted: true });
  });

  it('retries a conflict with a new fetch, and answers 500 after five conflicts in a row', async () => {
    let conflicts = 0;
    const t = setup((real) => ({
      ...real,
      applyProduct: (id, state, expected) =>
        conflicts-- > 0 ? Promise.resolve('conflict') : real.applyProduct(id, state, expected),
    }));
    conflicts = 2;
    expect((await t.send('evt_test_c1', 'product.updated', { id: 'prod_test_1' })).status).toBe(
      200,
    );
    expect(t.calls).toHaveLength(3);
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Pro plan' });
    conflicts = Infinity;
    t.calls.length = 0;
    expect((await t.send('evt_test_c2', 'product.updated', { id: 'prod_test_1' })).status).toBe(
      500,
    );
    expect(t.calls).toHaveLength(5);
    expect(t.events.size()).toBe(1); // only the first delivery is recorded; Stripe sends the second again
  });

  it('answers 500 for the deliveries that lose every round when more than five arrive at once, and a redelivery then succeeds', async () => {
    const t = setup();
    const send = (i: number) =>
      t.send(`evt_test_m${String(i)}`, 'product.updated', { id: 'prod_test_1' });
    const responses = await Promise.all(Array.from({ length: 12 }, (_, i) => send(i)));
    const failed = responses.flatMap((r, i) => (r.status === 500 ? [i] : []));
    expect(failed.length).toBeGreaterThan(0);
    expect(responses.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(5);
    for (const i of failed) expect((await send(i)).status).toBe(200); // Stripe sends it again
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Pro plan' });
  });

  it('lets five simultaneous deliveries for one product all finish with the latest state', async () => {
    const t = setup();
    t.state.product = product({ name: 'Latest' });
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        t.send(`evt_test_s${String(i)}`, 'product.updated', { id: 'prod_test_1' }),
      ),
    );
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(t.db.docs.get(PRODUCT_DOC)).toMatchObject({ name: 'Latest' });
  });
});

describe('createCatalogueHandlers', () => {
  it('registers exactly the six event types and refuses an unusable client or store', () => {
    const stripe = {
      products: { retrieve: () => Promise.resolve(null) },
      prices: { retrieve: () => Promise.resolve(null) },
    };
    const catalogue = createFirestoreCatalogueStore(createFakePaymentDb());
    expect(Object.keys(createCatalogueHandlers({ stripe, catalogue })).sort()).toEqual([
      'price.created',
      'price.deleted',
      'price.updated',
      'product.created',
      'product.deleted',
      'product.updated',
    ]);
    expect(() => createCatalogueHandlers({ stripe: {} as never, catalogue })).toThrow(TypeError);
    expect(() => createCatalogueHandlers({ stripe, catalogue: {} as never })).toThrow(TypeError);
    const withoutRevision = { ...catalogue, productRevision: undefined };
    expect(() => createCatalogueHandlers({ stripe, catalogue: withoutRevision as never })).toThrow(
      TypeError,
    );
  });
});
