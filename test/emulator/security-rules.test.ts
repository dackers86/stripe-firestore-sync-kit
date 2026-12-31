import { describe, expect, it } from 'vitest';
import { emulatorDb, uniqueCollection } from './support.js';

/*
 * The rules in firestore.rules, checked on the emulator as a client would meet them. The client calls go over the emulator's REST interface
 * with an unsigned ID token that names a user, which is how the emulator is told who is asking; the Admin SDK (which bypasses rules) only seeds the data.
 */
const HOST = process.env['FIRESTORE_EMULATOR_HOST'] ?? '127.0.0.1:8187';
const BASE = `http://${HOST}/v1/projects/demo-stripe-kit/databases/(default)/documents`;

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const tokenFor = (uid: string): string =>
  `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ user_id: uid, sub: uid, aud: 'demo-stripe-kit', iss: 'https://securetoken.google.com/demo-stripe-kit' })}.`;

async function call(
  method: string,
  path: string,
  uid: string | null,
  body?: unknown,
): Promise<number> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (uid !== null) headers['authorization'] = `Bearer ${tokenFor(uid)}`;
  const res = await fetch(`${BASE}/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await res.arrayBuffer();
  return res.status;
}

const COLLECTIONS = [
  { name: 'stripePayments', field: 'firebaseUid' },
  { name: 'stripeInvoices', field: 'firebaseUid' },
  { name: 'stripeSubscriptions', field: 'uid' },
  { name: 'stripeCustomerRecords', field: 'firebaseUid' },
] as const;

describe('Firestore security rules on the emulator', () => {
  for (const { name, field } of COLLECTIONS) {
    it(`${name}: the owner reads the document; another user, a signed-out client and every client write are refused`, async () => {
      const db = emulatorDb();
      const id = `doc_${uniqueCollection('x')}`;
      await db
        .collection(name)
        .doc(id)
        .set({ [field]: 'user_a', status: 'paid' });
      expect(await call('GET', `${name}/${id}`, 'user_a')).toBe(200);
      expect(await call('GET', `${name}/${id}`, 'user_b')).toBe(403);
      expect(await call('GET', `${name}/${id}`, null)).toBe(403);
      const fields = { status: { stringValue: 'changed' } };
      expect(
        await call('PATCH', `${name}/${id}?updateMask.fieldPaths=status`, 'user_a', { fields }),
      ).toBe(403);
      expect(await call('PATCH', `${name}/new_${id}`, 'user_a', { fields })).toBe(403);
      expect(await call('DELETE', `${name}/${id}`, 'user_a')).toBe(403);
      expect((await db.collection(name).doc(id).get()).data()?.['status']).toBe('paid');
    });
  }

  it('a list query is allowed only when it filters on the owner field, and then returns only the owner documents', async () => {
    const db = emulatorDb();
    const tag = uniqueCollection('u');
    await db
      .collection('stripePayments')
      .doc(`${tag}_1`)
      .set({ firebaseUid: `a_${tag}`, status: 'paid' });
    await db
      .collection('stripePayments')
      .doc(`${tag}_2`)
      .set({ firebaseUid: `b_${tag}`, status: 'paid' });
    const query = (uid: string, filterUid: string | null) =>
      fetch(`${BASE}:runQuery`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${tokenFor(uid)}` },
        body: JSON.stringify({
          structuredQuery: {
            from: [{ collectionId: 'stripePayments' }],
            ...(filterUid === null
              ? {}
              : {
                  where: {
                    fieldFilter: {
                      field: { fieldPath: 'firebaseUid' },
                      op: 'EQUAL',
                      value: { stringValue: filterUid },
                    },
                  },
                }),
          },
        }),
      });
    expect((await query(`a_${tag}`, null)).status).toBe(403);
    expect((await query(`a_${tag}`, `b_${tag}`)).status).toBe(403);
    const own = await query(`a_${tag}`, `a_${tag}`);
    expect(own.status).toBe(200);
    const rows = (await own.json()) as { document?: { name: string } }[];
    expect(
      rows.filter((r) => r.document !== undefined).map((r) => r.document?.name.split('/').pop()),
    ).toEqual([`${tag}_1`]);
  });

  it('the customer mapping is closed to clients: its owner cannot read, list or change it', async () => {
    const db = emulatorDb();
    const id = `map_${uniqueCollection('m')}`;
    await db
      .collection('stripeCustomers')
      .doc(id)
      .set({ uid: 'user_a', customerId: 'cus_test_1', recordedAt: 1 });
    expect(await call('GET', `stripeCustomers/${id}`, 'user_a')).toBe(403);
    expect(await call('GET', 'stripeCustomers', 'user_a')).toBe(403);
    expect(
      await call('PATCH', `stripeCustomers/${id}?updateMask.fieldPaths=customerId`, 'user_a', {
        fields: { customerId: { stringValue: 'cus_test_2' } },
      }),
    ).toBe(403);
    expect(await call('DELETE', `stripeCustomers/${id}`, 'user_a')).toBe(403);
    expect((await db.collection('stripeCustomers').doc(id).get()).data()?.['customerId']).toBe(
      'cus_test_1',
    );
  });

  it('the backfill position is closed to clients: a signed-in user and an anonymous caller cannot read, list, change or delete it', async () => {
    const db = emulatorDb();
    await db
      .collection('stripeBackfillState')
      .doc('position')
      .set({ passStartedAt: 1, passDone: true, stuckRuns: 0 });
    const fields = { fields: { stuckRuns: { integerValue: '9' } } };
    for (const uid of ['user_a', null]) {
      const who = uid ?? 'anonymous';
      expect(await call('GET', 'stripeBackfillState/position', uid), who).toBe(403);
      expect(await call('GET', 'stripeBackfillState', uid), who).toBe(403);
      expect(
        await call(
          'PATCH',
          'stripeBackfillState/position?updateMask.fieldPaths=stuckRuns',
          uid,
          fields,
        ),
        who,
      ).toBe(403);
      expect(await call('DELETE', 'stripeBackfillState/position', uid), who).toBe(403);
    }
    expect(
      (await db.collection('stripeBackfillState').doc('position').get()).data()?.['stuckRuns'],
    ).toBe(0);
  });

  it('the trial records are closed to clients: a signed-in user and an anonymous caller cannot read, list, create, change or delete them', async () => {
    const db = emulatorDb();
    const id = `trial_${uniqueCollection('t')}`;
    await db
      .collection('stripeTrials')
      .doc(id)
      .set({ uid: 'user_a', priceId: 'price_test_1', claimed: true, claimedAt: 1 });
    const fields = { fields: { claimed: { booleanValue: false } } };
    for (const uid of ['user_a', null]) {
      const who = uid ?? 'anonymous';
      expect(await call('GET', `stripeTrials/${id}`, uid), who).toBe(403);
      expect(await call('GET', 'stripeTrials', uid), who).toBe(403);
      expect(
        await call('PATCH', `stripeTrials/${id}?updateMask.fieldPaths=claimed`, uid, fields),
        who,
      ).toBe(403);
      expect(await call('PATCH', `stripeTrials/new_${id}`, uid, fields), who).toBe(403);
      expect(await call('DELETE', `stripeTrials/${id}`, uid), who).toBe(403);
    }
    expect((await db.collection('stripeTrials').doc(id).get()).data()?.['claimed']).toBe(true);
    expect((await db.collection('stripeTrials').doc(`new_${id}`).get()).exists).toBe(false);
  });

  it('the erased-user marks are closed to clients: a signed-in user and an anonymous caller cannot read, list, create, change or delete them', async () => {
    const db = emulatorDb();
    const id = `erased_${uniqueCollection('x')}`;
    await db.collection('stripeErasedUsers').doc(id).set({ erased: true, changedAt: 1 });
    const fields = { fields: { erased: { booleanValue: false } } };
    for (const uid of ['user_a', null]) {
      const who = uid ?? 'anonymous';
      expect(await call('GET', `stripeErasedUsers/${id}`, uid), who).toBe(403);
      expect(await call('GET', 'stripeErasedUsers', uid), who).toBe(403);
      expect(
        await call('PATCH', `stripeErasedUsers/${id}?updateMask.fieldPaths=erased`, uid, fields),
        who,
      ).toBe(403);
      expect(await call('PATCH', `stripeErasedUsers/new_${id}`, uid, fields), who).toBe(403);
      expect(await call('DELETE', `stripeErasedUsers/${id}`, uid), who).toBe(403);
    }
    expect((await db.collection('stripeErasedUsers').doc(id).get()).data()?.['erased']).toBe(true);
    expect((await db.collection('stripeErasedUsers').doc(`new_${id}`).get()).exists).toBe(false);
  });

  it('the unlinked subscriptions are closed to clients: a signed-in user and an anonymous caller cannot read, list, create, change or delete them', async () => {
    const db = emulatorDb();
    const id = `sub_${uniqueCollection('u')}`;
    await db
      .collection('stripeUnlinkedSubscriptions')
      .doc(id)
      .set({ customerId: 'cus_test_1', status: 'active', uid: 'user_a', observedAtMs: 1 });
    const fields = { fields: { status: { stringValue: 'canceled' } } };
    for (const uid of ['user_a', null]) {
      const who = uid ?? 'anonymous';
      expect(await call('GET', `stripeUnlinkedSubscriptions/${id}`, uid), who).toBe(403);
      expect(await call('GET', 'stripeUnlinkedSubscriptions', uid), who).toBe(403);
      expect(
        await call(
          'PATCH',
          `stripeUnlinkedSubscriptions/${id}?updateMask.fieldPaths=status`,
          uid,
          fields,
        ),
        who,
      ).toBe(403);
      expect(await call('PATCH', `stripeUnlinkedSubscriptions/new_${id}`, uid, fields), who).toBe(
        403,
      );
      expect(await call('DELETE', `stripeUnlinkedSubscriptions/${id}`, uid), who).toBe(403);
    }
    const kept = await db.collection('stripeUnlinkedSubscriptions').doc(id).get();
    expect(kept.data()?.['status']).toBe('active');
    expect((await db.collection('stripeUnlinkedSubscriptions').doc(`new_${id}`).get()).exists).toBe(
      false,
    );
  });

  it('the event records and any collection the kit does not list are closed to clients, even to a signed-in user', async () => {
    const db = emulatorDb();
    const id = `evt_${uniqueCollection('e')}`;
    await db.collection('stripeEvents').doc(id).set({ type: 'x', uid: 'user_a' });
    await db.collection('somethingElse').doc(id).set({ firebaseUid: 'user_a', uid: 'user_a' });
    for (const path of [`stripeEvents/${id}`, `somethingElse/${id}`])
      expect(await call('GET', path, 'user_a'), path).toBe(403);
    expect(
      await call('PATCH', `somethingElse/${id}`, 'user_a', { fields: { a: { stringValue: 'b' } } }),
    ).toBe(403);
  });

  it('the server (Admin SDK) is not stopped by the rules: it writes and reads every kit collection', async () => {
    const db = emulatorDb();
    const id = `srv_${uniqueCollection('s')}`;
    for (const { name, field } of COLLECTIONS) {
      await db
        .collection(name)
        .doc(id)
        .set({ [field]: 'user_a' });
      expect((await db.collection(name).doc(id).get()).exists).toBe(true);
    }
  });
});
