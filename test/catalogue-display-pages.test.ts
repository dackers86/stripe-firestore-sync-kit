import { describe, expect, it } from 'vitest';
import { createFirestoreDisplayCatalogue, type DisplayProduct } from '../src/catalogue/display.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const DISPLAY = 'stripeCatalogueDisplay';
const doc = (name: string, amount = 1900): DisplayProduct => ({
  name,
  description: null,
  images: [],
  defaultPriceId: null,
  prices: [
    {
      id: 'price_test_1',
      amount,
      currency: 'eur',
      taxBehavior: null,
      type: 'one_time',
      interval: null,
      intervalCount: null,
    },
  ],
});

/** A fake database that records every collection that is read or written, and every write. */
function watched() {
  const db = createFakePaymentDb();
  const touched = new Set<string>();
  const real = db.collection.bind(db);
  (db as { collection: typeof db.collection }).collection = (path: string) => {
    touched.add(path);
    return real(path);
  };
  let writes = 0;
  const run = db.runTransaction.bind(db);
  (db as { runTransaction: typeof db.runTransaction }).runTransaction = (update) =>
    run((transaction) =>
      update({
        ...transaction,
        set: (...args) => ((writes += 1), transaction.set(...args)),
        delete: (ref) => ((writes += 1), transaction.delete(ref)),
      }),
    );
  return { db, touched, writes: () => writes };
}
const seed = (db: ReturnType<typeof createFakePaymentDb>, ids: string[]) => {
  for (const id of ids) db.docs.set(`${DISPLAY}/${id}`, { ...doc(`Name ${id}`) });
};

describe('listIds', () => {
  it('lists the ids of the display documents in id order, whatever order they were written in', async () => {
    const { db } = watched();
    seed(db, ['prod_c', 'prod_a', 'prod_b']);
    expect(await createFirestoreDisplayCatalogue(db).listIds(undefined, 10)).toEqual([
      'prod_a',
      'prod_b',
      'prod_c',
    ]);
  });

  it('starts after the given id and stops at the limit, so a second call continues where the first ended', async () => {
    const { db } = watched();
    seed(db, ['prod_a', 'prod_b', 'prod_c', 'prod_d', 'prod_e']);
    const display = createFirestoreDisplayCatalogue(db);
    expect(await display.listIds(undefined, 2)).toEqual(['prod_a', 'prod_b']);
    expect(await display.listIds('prod_b', 2)).toEqual(['prod_c', 'prod_d']);
    expect(await display.listIds('prod_d', 2)).toEqual(['prod_e']);
    expect(await display.listIds('prod_e', 2)).toEqual([]);
    expect(
      await createFirestoreDisplayCatalogue(createFakePaymentDb()).listIds(undefined, 5),
    ).toEqual([]);
  });

  it('reads only the display collection', async () => {
    const w = watched();
    seed(w.db, ['prod_a']);
    w.db.docs.set('stripeProducts/prod_a', { name: 'private', active: true });
    await createFirestoreDisplayCatalogue(w.db).listIds(undefined, 5);
    expect([...w.touched]).toEqual([DISPLAY]);
  });

  it('refuses a limit that is not a whole number from 1 to 500, and an id that is not a product id', async () => {
    const display = createFirestoreDisplayCatalogue(createFakePaymentDb());
    for (const limit of [0, -1, 1.5, 501, Number.NaN])
      await expect(display.listIds(undefined, limit), String(limit)).rejects.toThrow('limit');
    for (const after of ['no.pe', 'prod_a/../b', ''])
      await expect(display.listIds(after, 5), after).rejects.toThrow('product id');
  });
});

describe('replace', () => {
  it('writes a new document, and says unchanged, without a write, for the same document again', async () => {
    const w = watched();
    const display = createFirestoreDisplayCatalogue(w.db);
    expect(await display.replace('prod_a', doc('Pro'))).toBe('written');
    const afterFirst = w.writes();
    expect(w.db.docs.get(`${DISPLAY}/prod_a`)).toEqual(doc('Pro'));
    expect(await display.replace('prod_a', doc('Pro'))).toBe('unchanged');
    expect(w.writes()).toBe(afterFirst);
  });

  it('replaces the whole document when something differs, a field or a price', async () => {
    const { db } = watched();
    const display = createFirestoreDisplayCatalogue(db);
    db.docs.set(`${DISPLAY}/prod_a`, { ...doc('Pro'), stale: 'field' });
    expect(await display.replace('prod_a', doc('Pro'))).toBe('written'); // a field that the projection does not write is a difference
    expect(db.docs.get(`${DISPLAY}/prod_a`)).not.toHaveProperty('stale');
    expect(await display.replace('prod_a', doc('Pro', 2900))).toBe('written');
    expect(await display.replace('prod_a', doc('Pro renamed', 2900))).toBe('written');
    expect((db.docs.get(`${DISPLAY}/prod_a`) as unknown as DisplayProduct).name).toBe(
      'Pro renamed',
    );
  });

  it('removes a document when given none, says unchanged when there was none, and never writes for that', async () => {
    const w = watched();
    const display = createFirestoreDisplayCatalogue(w.db);
    seed(w.db, ['prod_a']);
    expect(await display.replace('prod_a', null)).toBe('removed');
    expect(w.db.docs.has(`${DISPLAY}/prod_a`)).toBe(false);
    const writes = w.writes();
    expect(await display.replace('prod_a', null)).toBe('unchanged');
    expect(w.writes()).toBe(writes);
  });

  it('touches only the display collection, and refuses an id that is not a product id', async () => {
    const w = watched();
    const display = createFirestoreDisplayCatalogue(w.db);
    w.db.docs.set('stripeProducts/prod_a', { name: 'private', active: true });
    await display.replace('prod_a', doc('Pro'));
    await display.replace('prod_b', null);
    expect([...w.touched]).toEqual([DISPLAY]);
    expect(w.db.docs.get('stripeProducts/prod_a')).toEqual({ name: 'private', active: true });
    await expect(display.replace('no.pe', doc('x'))).rejects.toThrow('product id');
  });
});
