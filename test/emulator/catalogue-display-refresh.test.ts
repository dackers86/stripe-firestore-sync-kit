import { describe, expect, it } from 'vitest';
import {
  createFirestoreDisplayCatalogue,
  type DisplayProduct,
} from '../../src/catalogue/display.js';
import {
  refreshDisplayCatalogue,
  type DisplayRefreshStripe,
} from '../../src/catalogue/refresh-display.js';
import { emulatorDb, uniqueCollection } from './support.js';

const shown = (name: string, amount: number): DisplayProduct => ({
  name,
  description: null,
  images: [],
  defaultPriceId: null,
  prices: [
    {
      id: `price_${name}`,
      amount,
      currency: 'eur',
      type: 'one_time',
      interval: null,
      intervalCount: null,
    },
  ],
});

describe('the bounded display refresh on the emulator', () => {
  it('pages through the display collection in id order, fixes what drifted, and leaves the private collections alone', async () => {
    const db = emulatorDb();
    const collection = uniqueCollection('display');
    const products = uniqueCollection('products');
    const prices = uniqueCollection('prices');
    const display = createFirestoreDisplayCatalogue(db, {
      collection,
      productsCollection: products,
      pricesCollection: prices,
    });
    await db.collection(products).doc('prod_a').set({ name: 'private A', active: true });

    // written in a different order from the id order, to show that paging follows the id
    await display.replace('prod_c', shown('c', 300));
    await display.replace('prod_a', shown('a', 100));
    await display.replace('prod_b', shown('b', 200));
    expect(await display.listIds(undefined, 2)).toEqual(['prod_a', 'prod_b']);
    expect(await display.listIds('prod_b', 2)).toEqual(['prod_c']);
    expect(await display.replace('prod_a', shown('a', 100))).toBe('unchanged');

    const stripe: DisplayRefreshStripe = {
      products: {
        retrieve: (id) =>
          Promise.resolve(
            id === 'prod_b'
              ? null
              : {
                  id,
                  name: id.slice(5),
                  active: true,
                  description: null,
                  default_price: null,
                  images: [],
                  livemode: false,
                  created: 1,
                },
          ),
      },
      prices: {
        list: ({ product }) =>
          Promise.resolve({
            data: [
              {
                id: `price_${product.slice(5)}`,
                product,
                active: true,
                currency: 'eur',
                unit_amount: product === 'prod_c' ? 350 : product === 'prod_a' ? 100 : 200,
                type: 'one_time',
                recurring: null,
                lookup_key: null,
                livemode: false,
                created: 1,
              },
            ],
            has_more: false,
          }),
      },
    };
    const first = await refreshDisplayCatalogue({ stripe, display, maxProducts: 2 });
    expect(first).toMatchObject({ checked: 2, unchanged: 1, removed: 1, nextCursor: 'prod_b' });
    const second = await refreshDisplayCatalogue({
      stripe,
      display,
      maxProducts: 2,
      after: first.nextCursor,
    });
    expect(second).toMatchObject({ checked: 1, written: 1, nextCursor: undefined });

    expect((await db.collection(collection).doc('prod_c').get()).data()).toEqual(shown('c', 350));
    expect((await db.collection(collection).doc('prod_b').get()).exists).toBe(false);
    expect((await db.collection(products).doc('prod_a').get()).data()).toEqual({
      name: 'private A',
      active: true,
    });
    expect((await db.collection(prices).limit(5).get()).empty).toBe(true);
  });
});
