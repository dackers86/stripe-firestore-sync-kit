import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { createFirestoreCatalogueStore } from '../../src/catalogue/firestore-catalogue-store.js';
import { createFirestoreDisplayCatalogue } from '../../src/catalogue/display.js';
import { emulatorDb } from './support.js';

/*
 * The opt-in rules in firestore.catalogue-display.rules, checked on the emulator as a client meets them (REST calls with no token or an unsigned
 * token, as in security-rules.test.ts). The emulator has one rule set, so the test loads the opt-in file, and puts the shipped file back after.
 * The collections have fixed names here (the rules name the display collection); the documents have unique ids.
 */
const HOST = process.env['FIRESTORE_EMULATOR_HOST'] ?? '127.0.0.1:8187';
const BASE = `http://${HOST}/v1/projects/demo-stripe-kit/databases/(default)/documents`;
const RULES_URL = `http://${HOST}/emulator/v1/projects/demo-stripe-kit:securityRules`;
const SHIPPED = readFileSync('firestore.rules', 'utf8');
const OPT_IN = readFileSync('firestore.catalogue-display.rules', 'utf8');

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid: string): string =>
  `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ user_id: uid, sub: uid, aud: 'demo-stripe-kit', iss: 'https://securetoken.google.com/demo-stripe-kit' })}.`;

async function loadRules(content: string): Promise<void> {
  const res = await fetch(RULES_URL, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
  });
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`the emulator did not take the rules: ${String(res.status)}`);
}
async function call(method: string, path: string, uid: string | null, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (uid !== null) headers['authorization'] = `Bearer ${token(uid)}`;
  const res = await fetch(`${BASE}/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await res.arrayBuffer();
  return res.status;
}

describe('the opt-in file differs from the shipped file by the display block only', () => {
  it('is the shipped rules with one match block added', () => {
    const start = OPT_IN.indexOf('    // Opt-in');
    const end = OPT_IN.indexOf('    match /{document=**}');
    expect(start).toBeGreaterThan(0);
    expect(OPT_IN.slice(0, start) + OPT_IN.slice(end)).toBe(SHIPPED);
    expect(OPT_IN.slice(start, end)).toContain('match /stripeCatalogueDisplay/{id}');
  });
});

describe('the client-readable catalogue on the emulator', () => {
  afterAll(async () => {
    await loadRules(SHIPPED);
  });

  it('shipped rules: the display collection is closed to every client', async () => {
    await loadRules(SHIPPED);
    const db = emulatorDb();
    const id = `prod_shipped_${String(Date.now())}`;
    await db.collection('stripeCatalogueDisplay').doc(id).set({ name: 'Pro' });
    expect(await call('GET', `stripeCatalogueDisplay/${id}`, null)).toBe(403);
    expect(await call('GET', `stripeCatalogueDisplay/${id}`, 'user_a')).toBe(403);
  });

  it('opt-in rules: a client reads the display collection, cannot write it, and cannot read the private catalogue', async () => {
    const db = emulatorDb();
    const id = `prod_optin_${String(Date.now())}`;
    const priceId = `price_optin_${String(Date.now())}`;
    const catalogue = createFirestoreCatalogueStore(db);
    const display = createFirestoreDisplayCatalogue(db);
    const base = { observedAt: 1, deleted: false, created: 1 };
    await catalogue.applyProduct(
      id,
      {
        ...base,
        name: 'Pro plan',
        active: true,
        description: 'All features',
        defaultPriceId: priceId,
        images: ['https://files.example.test/pro.png'],
      },
      'absent',
    );
    await catalogue.applyPrice(
      priceId,
      {
        ...base,
        productId: id,
        active: true,
        currency: 'eur',
        unitAmount: 1900,
        type: 'recurring',
        interval: 'month',
        intervalCount: 1,
        billingScheme: 'per_unit',
        usageType: 'licensed',
        tiersMode: null,
        tiers: null,
        lookupKey: null,
      },
      'absent',
    );
    await expect(display.refresh(id)).resolves.toBe('written');

    await loadRules(OPT_IN);
    // read: signed in or not
    expect(await call('GET', `stripeCatalogueDisplay/${id}`, null)).toBe(200);
    expect(await call('GET', `stripeCatalogueDisplay/${id}`, 'user_a')).toBe(200);
    // write: refused for everyone, and the document is unchanged
    const fields = { name: { stringValue: 'changed' } };
    expect(
      await call('PATCH', `stripeCatalogueDisplay/${id}?updateMask.fieldPaths=name`, 'user_a', {
        fields,
      }),
    ).toBe(403);
    expect(await call('PATCH', `stripeCatalogueDisplay/new_${id}`, null, { fields })).toBe(403);
    expect(await call('DELETE', `stripeCatalogueDisplay/${id}`, 'user_a')).toBe(403);
    expect((await db.collection('stripeCatalogueDisplay').doc(id).get()).data()?.['name']).toBe(
      'Pro plan',
    );
    // the private catalogue stays closed
    for (const path of [`stripeProducts/${id}`, `stripePrices/${priceId}`]) {
      expect(await call('GET', path, null)).toBe(403);
      expect(await call('GET', path, 'user_a')).toBe(403);
    }
    expect(
      await call('PATCH', `stripeProducts/${id}?updateMask.fieldPaths=name`, 'user_a', { fields }),
    ).toBe(403);
    // an archived product disappears from what a client reads
    await catalogue.applyProduct(
      id,
      {
        ...base,
        observedAt: 2,
        name: 'Pro plan',
        active: false,
        description: null,
        defaultPriceId: null,
        images: [],
      },
      await catalogue.productRevision(id),
    );
    await expect(display.refresh(id)).resolves.toBe('removed');
    expect(await call('GET', `stripeCatalogueDisplay/${id}`, 'user_a')).toBe(404);
  });

  it('shows the active price of a product with more than 100 archived prices', async () => {
    const db = emulatorDb();
    const id = `prod_many_${String(Date.now())}`;
    const price = { productId: id, unitAmount: 5, currency: 'gbp', type: 'one_time' };
    await db.collection('stripeProducts').doc(id).set({ name: 'N', active: true, deleted: false });
    const batch = db.batch();
    for (let n = 0; n < 101; n += 1)
      batch.set(db.collection('stripePrices').doc(`price_a_${id}_${String(n)}`), {
        ...price,
        active: false,
      });
    batch.set(db.collection('stripePrices').doc(`price_z_${id}`), { ...price, active: true });
    await batch.commit();
    await expect(createFirestoreDisplayCatalogue(db).refresh(id)).resolves.toBe('written');
  });
});
