import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';
import { findSamples, root, RUN_SAMPLES, type SampleId } from '../support/samples.js';
import { calls, resetStripe } from '../support/sample-stripe.js';

/** What the queued sample enqueued, by queue name. The Cloud Tasks queue is replaced by this stand-in. */
const enqueued = vi.hoisted((): { queue: string; data: unknown }[] => []);
vi.mock('firebase-admin/functions', () => ({
  getFunctions: () => ({
    taskQueue: (queue: string) => ({
      // as a queue does, it keeps a JSON copy of the data
      enqueue: (data: unknown) =>
        Promise.resolve(void enqueued.push({ queue, data: JSON.parse(JSON.stringify(data)) })),
    }),
  }),
}));
// Only the Firestore emulator runs here, so Auth is a stand-in that knows a user with no claims.
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({
    getUser: () => Promise.resolve({ customClaims: undefined }),
    setCustomUserClaims: () => Promise.resolve(),
  }),
}));
// Stripe is a stand-in too: no sample reaches Stripe.
vi.mock('stripe', async () => ({
  default: (await import('../support/sample-stripe.js')).SampleStripe,
}));

// Every sample of the shipped pages and the examples runs here against the Firestore emulator. A module with exported functions is loaded and
// its functions are called; a fragment is run after the lines that give it the names it expects its reader to have.
const dir = join(root, 'test', 'emulator', '.samples');
const samples = findSamples();

// Environment the samples read, with made-up test values only.
process.env['GCLOUD_PROJECT'] = 'demo-stripe-kit';
process.env['STRIPE_KEY'] = 'sk_test_' + 'emulatorfake0000000000';
process.env['STRIPE_API_KEY'] = process.env['STRIPE_KEY'];
process.env['STRIPE_SECRET_KEY'] = process.env['STRIPE_KEY'];
process.env['STRIPE_TEST_SECRET_KEY'] = process.env['STRIPE_KEY'];
process.env['STRIPE_WEBHOOK_SECRET'] = FAKE_SECRET;
process.env['ERASED_MARK_KEY'] = 'made-up-erasure-key-for-tests';

interface Callable {
  run(request: unknown): Promise<unknown>;
}
type Loaded = Record<string, unknown>;

/** Writes the code, with the kit taken from the source, and imports it. `before` and `after` surround a fragment. */
async function load(id: SampleId, before = '', after = ''): Promise<Loaded> {
  for (const app of getApps()) await deleteApp(app);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${id.replace(/\W/g, '_')}.ts`);
  const code = samples.get(id) ?? '';
  writeFileSync(
    file,
    `${before}\n${code}\n${after}\n`
      .replaceAll("'@dacks_developer/stripe-firestore-sync-kit/lib'", "'../../../src/index.js'")
      .replaceAll("'../../src/index.js'", "'../../../src/index.js'"),
  );
  return (await import(/* @vite-ignore */ file)) as Loaded;
}

/** Lines that give a fragment an app and the named exports of the kit. */
const given = (names: string[], extra = '') => `
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
${names.length === 0 ? '' : `import { ${names.join(', ')} } from '@dacks_developer/stripe-firestore-sync-kit/lib';`}
initializeApp();
${extra}`;

let sent = 0;
/** Sends one signed event, of a type with no handler, to the endpoint of a loaded sample, and reads its record. */
async function deliver(mod: Loaded) {
  sent += 1;
  const id = `evt_sample_${String(Date.now())}_${String(sent)}`;
  const body = eventBody({ id, type: 'some.future.event' });
  const headers = { 'stripe-signature': header(FAKE_SECRET, Math.floor(Date.now() / 1000), body) };
  const reply: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      reply.status = code;
      return res;
    },
    json(value: unknown) {
      reply.body = value;
      return res;
    },
    send(value: unknown) {
      reply.body = value;
      return res;
    },
    set() {
      return res;
    },
  };
  await (mod['stripeWebhook'] as (req: unknown, res: unknown) => unknown)(
    { method: 'POST', headers, rawBody: Buffer.from(body), body: undefined },
    res,
  );
  const outcome = async () =>
    (await getFirestore().collection('stripeEvents').doc(id).get()).data()?.['outcome'] as unknown;
  return { status: reply.status, body: reply.body, outcome };
}

const webhook = async (mod: Loaded) => {
  const result = await deliver(mod);
  expect(result.status).toBe(200);
  expect(await result.outcome()).toBe('skipped');
};
const call = (mod: Loaded, name: string, data: unknown, uid = `sample_${String(Date.now())}`) =>
  (mod[name] as Callable).run({ auth: { uid, token: {} }, data });
const app = () => (getApps()[0] ?? initializeApp(), getFirestore());

const RUNS: Record<SampleId, () => Promise<void>> = {
  'README.md#0': async () => webhook(await load('README.md#0')),
  'docs/installation-guide.md#2': async () => webhook(await load('docs/installation-guide.md#2')),
  'docs/installation-guide.md#1': async () => {
    enqueued.length = 0;
    const mod = await load(
      'docs/installation-guide.md#1',
      "import { initializeApp } from 'firebase-admin/app';\ninitializeApp();",
    );
    const id = `evt_replay_${String(Date.now())}`;
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    await app()
      .collection('stripeEvents')
      .doc(id)
      .set({ type: 'some.future.event', receivedAt: old, outcome: 'queued' });
    await (mod['stripeQueuedReplay'] as Callable).run({});
    expect(calls).toContain('events.retrieve');
    const job = enqueued.find(
      (item) => (item.data as { event?: { id?: unknown } }).event?.id === id,
    );
    expect(job?.queue).toBe('stripeWorker');
    expect(job?.data).toMatchObject({
      event: { id, type: 'some.future.event', livemode: false },
      receivedMs: Date.parse(old),
    });
  },
  'docs/installation-guide.md#0': async () => {
    enqueued.length = 0;
    const mod = await load('docs/installation-guide.md#0');
    const result = await deliver(mod);
    expect(result).toMatchObject({ status: 200, body: { received: true, queued: true } });
    expect(await result.outcome()).toBe('queued');
    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]?.queue).toBe('stripeWorker');
    await (mod['stripeWorker'] as Callable).run({ data: enqueued[0]?.data });
    expect(await result.outcome()).toBe('skipped');
  },
  'docs/installation-guide.md#3': async () => {
    const mod = await load('docs/installation-guide.md#3');
    expect(await call(mod, 'createCheckout', { priceId: 'price_REPLACE_ME' })).toHaveProperty(
      'url',
    );
    expect(calls).toContain('checkout.sessions.create');
  },
  'docs/installation-guide.md#4': async () => {
    const mod = await load('docs/installation-guide.md#4');
    await expect(call(mod, 'openPortal', {})).rejects.toMatchObject({ message: 'no_customer' });
  },
  'docs/installation-guide.md#5': async () => {
    const mod = await load('docs/installation-guide.md#5');
    await expect(call(mod, 'confirmCheckout', { sessionId: 'cs_test_1' })).rejects.toMatchObject({
      message: 'session_not_found',
    });
  },
  'examples/checkout-and-portal/index.ts': async () => {
    const mod = await load('examples/checkout-and-portal/index.ts');
    await webhook(mod);
    await expect(call(mod, 'openPortal', {})).rejects.toMatchObject({ message: 'no_customer' });
    await expect(call(mod, 'createCheckout', { priceId: 'price_unlisted' })).rejects.toMatchObject({
      message: 'price_not_allowed',
    });
  },
  'examples/entitlement-claims/index.ts': async () => {
    const mod = await load('examples/entitlement-claims/index.ts');
    await webhook(mod);
    expect(await call(mod, 'readAccess', {})).toEqual({ entitled: false, plan: null });
  },
  'examples/scheduled-backfill/index.ts': async () => {
    const mod = await load('examples/scheduled-backfill/index.ts');
    // Stripe is a stand-in that lists no events, so the run lists none and records nothing.
    await expect((mod['recoverMissedEvents'] as Callable).run({})).resolves.toBeUndefined();
  },
  'docs/user-erasure.md#0': async () => {
    const mod = await load('docs/user-erasure.md#0'); // the sample starts the app itself
    const uid = `erase_${String(Date.now())}`;
    await app().collection('stripeSubscriptions').doc(`sub_${uid}`).set({ uid });
    await (mod['eraseOnUserDeleted'] as Callable).run({ data: { uid } });
    expect((await app().collection('stripeSubscriptions').doc(`sub_${uid}`).get()).exists).toBe(
      false,
    );
  },
  'docs/user-erasure.md#1': async () => {
    const mod = await load(
      'docs/user-erasure.md#1',
      given(
        [
          'createFirestoreErasedStore',
          'createUserErasure',
          'createPaymentHandlers',
          'createFirestoreCustomerStore',
          'createFirestorePaymentStore',
          'createErasureStripeClient',
          'createPaymentStripeClient',
        ],
        `const db = getFirestore();
const store = createFirestoreCustomerStore(db);
const stripe = createErasureStripeClient(process.env['STRIPE_KEY']);
const paymentClient = createPaymentStripeClient(process.env['STRIPE_KEY']);
const payments = createFirestorePaymentStore(db);`,
      ),
      'export { erase, erased };',
    );
    await (mod['erase'] as (e: unknown) => Promise<unknown>)({ data: { uid: 'sample_marked' } });
    expect(
      await (mod['erased'] as { isErased(u: string): Promise<boolean> }).isErased('sample_marked'),
    ).toBe(true);
  },
  'docs/user-erasure.md#2': async () => {
    await load(
      'docs/user-erasure.md#2',
      given(
        [
          'createCheckoutSession',
          'createStripeClient',
          'createFirestoreCustomerStore',
          'createMemoryErasedStore',
        ],
        `const stripe = createStripeClient(process.env['STRIPE_KEY']);
const store = createFirestoreCustomerStore(getFirestore());
const erased = createMemoryErasedStore();
const prices = { price_1: 'payment' as const };
const successUrls = ['https://app.example.com/done'];
const cancelUrls = ['https://app.example.com/cancel'];`,
      ),
    );
  },
  'docs/client-readable-catalogue.md#0': async () => {
    await load(
      'docs/client-readable-catalogue.md#0',
      given(
        ['createCatalogueStripeClient'],
        `const db = getFirestore();
const catalogueStripeClient = createCatalogueStripeClient(process.env['STRIPE_KEY']);`,
      ),
    );
  },
  'docs/client-readable-catalogue.md#1': async () => {
    const mod = await load(
      'docs/client-readable-catalogue.md#1',
      given(
        ['createFirestoreDisplayCatalogue'],
        'const display = createFirestoreDisplayCatalogue(getFirestore());',
      ),
      'export { result };',
    );
    expect(mod['result']).toBeDefined();
  },
  'docs/client-readable-catalogue.md#2': async () => {
    const mod = await load(
      'docs/client-readable-catalogue.md#2',
      given([], 'const db = getFirestore();'),
      'export { planName };',
    );
    // No subscription of this id exists in the emulator, so the sample answers null without reading the catalogue.
    const planName = mod['planName'] as (uid: string, id: string) => Promise<string | null>;
    expect(await planName('sample_plan', 'sub_missing')).toBeNull();
  },
  'docs/mobile-payment-sheet.md#0': async () => {
    const mod = await load(
      'docs/mobile-payment-sheet.md#0',
      given(['createMemoryErasedStore'], 'const erased = createMemoryErasedStore();'),
      'export { paymentSheet };',
    );
    const sheet = mod['paymentSheet'] as (r: unknown) => Promise<{ ok: boolean }>;
    expect((await sheet({ uid: 'sample_sheet', priceId: 'price_123' })).ok).toBe(true);
  },
  'docs/mobile-payment-sheet.md#1': async () => {
    const mod = await load(
      'docs/mobile-payment-sheet.md#1',
      `import { HttpsError, onCall } from 'firebase-functions/v2/https';
const paymentSheet = async () => ({ ok: true as const, clientSecret: 'a', ephemeralKeySecret: 'b', customerId: 'c' });`,
    );
    expect(await call(mod, 'preparePaymentSheet', { priceId: 'price_123' })).toEqual({
      clientSecret: 'a',
      ephemeralKeySecret: 'b',
      customerId: 'c',
    });
  },
  'docs/mobile-payment-sheet.md#2': async () => {
    const mod = await load(
      'docs/mobile-payment-sheet.md#2',
      given(
        ['createFirestoreCustomerStore', 'createMemoryErasedStore'],
        `const db = getFirestore();
const customerStore = createFirestoreCustomerStore(db);
const erased = createMemoryErasedStore();`,
      ),
      'export { subscriptionSheet };',
    );
    expect(typeof mod['subscriptionSheet']).toBe('function');
  },
  'docs/mobile-payment-sheet.md#3': async () => {
    const mod = await load(
      'docs/mobile-payment-sheet.md#3',
      given(
        ['createFirestoreCustomerStore'],
        `const db = getFirestore();
const stripe = new Stripe(globalThis.process.env['STRIPE_KEY'] ?? '');`,
      ) +
        "\nimport Stripe from 'stripe';\nimport { HttpsError, onCall } from 'firebase-functions/v2/https';",
      'export { customers };',
    );
    const uid = `sample_address_${String(Date.now())}`;
    const data = { line1: '1 Test Street', country: 'US' };
    await expect(call(mod, 'setBillingAddress', data, uid)).rejects.toThrow('no_customer');
    const customers = mod['customers'] as {
      putIfAbsent: (uid: string, customerId: string) => Promise<string>;
    };
    await customers.putIfAbsent(uid, 'cus_sample1');
    resetStripe();
    await call(mod, 'setBillingAddress', data, uid);
    expect(calls).toEqual(['customers.update']);
  },
  'docs/operations.md#0': async () => {
    const mod = await load(
      'docs/operations.md#0',
      given(
        [
          'createEventProcessor',
          'createBackfill',
          'createStripeEventsApi',
          'createFirestoreEventStore',
        ],
        `const endpointSecret = globalThis.process.env['STRIPE_WEBHOOK_SECRET'] ?? '';
const secretKey = globalThis.process.env['STRIPE_KEY'];
const store = createFirestoreEventStore(getFirestore());
const handlers = { 'payment_intent.succeeded': async () => undefined };`,
      ),
      'export { result };',
    );
    expect(mod['result']).toMatchObject({ listed: 0 });
  },
  'docs/operations.md#1': async () => {
    const printed = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await load(
      'docs/operations.md#1',
      given(
        ['createSubscriptionHandlers', 'createFirestoreSubscriptionStore'],
        `const subscriptionOptions = {
  erased: false as const,
  store: createFirestoreSubscriptionStore(getFirestore()),
  source: {
    retrieve: async (id: string) => ({ id, customerId: 'cus_sample', uid: 'user_sample', status: 'canceled',
      priceIds: [], currentPeriodEnd: null, cancelAtPeriodEnd: false, livemode: false }),
  },
};
await getFirestore().collection('stripeSubscriptions').doc('sub_REPLACE_ME').set({ status: 'active', syncedAt: new Date(Date.now() + 3_600_000) });`,
      ),
    );
    expect(printed.mock.calls).toEqual([['written']]);
    printed.mockRestore();
    const stored = await app().collection('stripeSubscriptions').doc('sub_REPLACE_ME').get();
    expect(stored.data()).toMatchObject({ status: 'canceled', uid: 'user_sample' });
  },
};

describe('every sample against the Firestore emulator', () => {
  beforeEach(() => {
    resetStripe();
  });

  it.each([...RUN_SAMPLES])('%s runs', { timeout: 60_000 }, async (id) => {
    await RUNS[id]();
  });

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
    rmSync(dir, { recursive: true, force: true });
  });
});
