import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION } from '../../src/checkout/stripe-client.js';
import { createFirestoreCatalogueStore } from '../../src/catalogue/firestore-catalogue-store.js';
import { createCatalogueHandlers } from '../../src/catalogue/handlers.js';
import { createCatalogueStripeClient } from '../../src/catalogue/stripe-client.js';
import { createFirestoreCustomerRecordStore } from '../../src/customers/firestore-record-store.js';
import { createCustomerRecordHandlers } from '../../src/customers/handlers.js';
import { createCustomerRecordsStripeClient } from '../../src/customers/stripe-client.js';
import { composeHandlers } from '../../src/webhook/compose.js';
import { createWebhookHandler } from '../../src/webhook/handler.js';
import { createMemoryEventStore } from '../../src/webhook/memory-store.js';
import { emulatorDb, uniqueCollection } from '../emulator/support.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, startFlow, waitFor } from './support.js';
import { ifOwned, owned } from './own.js';

const key = integrationKey();
const EVENTS = [
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'customer.tax_id.created',
  'customer.tax_id.updated',
  'customer.tax_id.deleted',
  'product.created',
  'product.updated',
  'product.deleted',
  'price.created',
  'price.updated',
];

describe.skipIf(key === undefined)(
  'customer and catalogue sync: Stripe test API -> signed webhook -> Firestore documents',
  () => {
    const cleanup = createCleanup();
    const tag = runTag();
    const customers = uniqueCollection('customers');
    const products = uniqueCollection('products');
    const prices = uniqueCollection('prices');
    const uid = `user_${tag}`;
    let stripe: Stripe;
    let stopFlow: () => Promise<void> = () => Promise.resolve();

    const doc = (
      collection: string,
      id: string,
      ready: (d: Record<string, unknown>) => boolean,
      what: string,
    ) =>
      waitFor(
        async () => {
          const snap = await emulatorDb().collection(collection).doc(id).get();
          const data = snap.exists ? snap.data() : undefined;
          return data !== undefined && ready(data) ? data : undefined;
        },
        what,
        60_000,
      );

    beforeAll(async () => {
      stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
      const db = emulatorDb();
      const flow = await startFlow(key ?? '', EVENTS);
      stopFlow = flow.stop;
      flow.useHandler(
        createWebhookHandler({
          endpointSecret: flow.secret,
          store: createMemoryEventStore(),
          handlers: composeHandlers(
            createCustomerRecordHandlers({
              erased: false,
              stripe: createCustomerRecordsStripeClient(key),
              customers: createFirestoreCustomerRecordStore(db, { collection: customers }),
            }),
            createCatalogueHandlers({
              stripe: createCatalogueStripeClient(key),
              catalogue: createFirestoreCatalogueStore(db, {
                productsCollection: products,
                pricesCollection: prices,
              }),
            }),
          ),
        }),
      );
    }, 120_000);

    afterAll(async () => {
      await stopFlow();
      await cleanup.run();
    }, 120_000);

    it('keeps the customer record in step: created, tax exemption changed, a tax id added and removed', async () => {
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      cleanup.add('delete customer', () =>
        ifOwned(stripe.customers, customer.id, (one) => stripe.customers.del(one)),
      );
      expect(await doc(customers, customer.id, () => true, 'the customer record')).toMatchObject({
        firebaseUid: uid,
        deleted: false,
        taxExempt: 'none',
      });
      await stripe.customers.update(await owned(stripe.customers, customer.id), {
        tax_exempt: 'exempt',
      });
      expect(
        await doc(customers, customer.id, (d) => d['taxExempt'] === 'exempt', 'the tax exemption'),
      ).toMatchObject({ taxExempt: 'exempt', deleted: false });
      const taxId = await stripe.customers.createTaxId(await owned(stripe.customers, customer.id), {
        type: 'gb_vat',
        value: 'GB123456789',
      });
      const withTaxId = await doc(
        customers,
        customer.id,
        (d) => Array.isArray(d['taxIds']) && d['taxIds'].length === 1,
        'the tax id',
      );
      expect((withTaxId['taxIds'] as { type: string }[])[0]?.type).toBe('gb_vat');
      await stripe.customers.deleteTaxId(await owned(stripe.customers, customer.id), taxId.id);
      expect(
        await doc(
          customers,
          customer.id,
          (d) => Array.isArray(d['taxIds']) && d['taxIds'].length === 0,
          'the tax id to be removed',
        ),
      ).toMatchObject({ taxExempt: 'exempt' });
    }, 180_000);

    it('marks a deleted customer as deleted and keeps it deleted', async () => {
      const customer = await stripe.customers.create({
        metadata: { [TAG_KEY]: tag, firebaseUid: uid },
      });
      await doc(customers, customer.id, () => true, 'the customer record');
      await stripe.customers.del(await owned(stripe.customers, customer.id));
      expect(
        await doc(customers, customer.id, (d) => d['deleted'] === true, 'the deletion'),
      ).toMatchObject({
        deleted: true,
      });
    }, 120_000);

    it('keeps the catalogue in step: a product and its price created, a product renamed, a price archived, a product deleted', async () => {
      const product = await stripe.products.create({
        name: `Kit test ${tag}`,
        description: 'A test product',
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive product', () =>
        ifOwned(stripe.products, product.id, (one) =>
          stripe.products.update(one, { active: false }),
        ),
      );
      expect(await doc(products, product.id, () => true, 'the product document')).toMatchObject({
        name: `Kit test ${tag}`,
        active: true,
        deleted: false,
      });
      await stripe.products.update(await owned(stripe.products, product.id), {
        name: `Kit test renamed ${tag}`,
      });
      expect(
        await doc(
          products,
          product.id,
          (d) => d['name'] === `Kit test renamed ${tag}`,
          'the new name',
        ),
      ).toMatchObject({ active: true });
      const price = await stripe.prices.create({
        product: product.id,
        currency: 'gbp',
        unit_amount: 1500,
        recurring: { interval: 'month' },
        lookup_key: `kit-${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      cleanup.add('archive price', () =>
        ifOwned(stripe.prices, price.id, (one) => stripe.prices.update(one, { active: false })),
      );
      expect(await doc(prices, price.id, () => true, 'the price document')).toMatchObject({
        productId: product.id,
        currency: 'gbp',
        unitAmount: 1500,
        interval: 'month',
        intervalCount: 1,
        lookupKey: `kit-${tag}`,
        active: true,
      });
      await stripe.prices.update(await owned(stripe.prices, price.id), { active: false });
      expect(
        await doc(prices, price.id, (d) => d['active'] === false, 'the archived price'),
      ).toMatchObject({
        active: false,
        deleted: false,
      });
      const gone = await stripe.products.create({
        name: `Kit test gone ${tag}`,
        metadata: { [TAG_KEY]: tag },
      });
      await doc(products, gone.id, () => true, 'the second product document');
      await stripe.products.del(await owned(stripe.products, gone.id));
      expect(
        await doc(products, gone.id, (d) => d['deleted'] === true, 'the product tombstone'),
      ).toMatchObject({
        active: false,
        deleted: true,
      });
    }, 180_000);
  },
);
