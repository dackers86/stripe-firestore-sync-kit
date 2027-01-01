import { readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { emulatorDb, uniqueCollection } from './support.js';

/*
 * The rules examples in the guide and the function kit page, taken from the pages themselves and tried on the emulator as a client would meet them
 * (REST calls with an unsigned token, as in security-rules.test.ts; a custom claim is a field of that token). The emulator has one rule set, so each
 * case loads the shipped rules with the one example added before the final deny, and the shipped rules are put back after.
 */
const HOST = process.env['FIRESTORE_EMULATOR_HOST'] ?? '127.0.0.1:8187';
const BASE = `http://${HOST}/v1/projects/demo-stripe-kit/databases/(default)/documents`;
const RULES_URL = `http://${HOST}/emulator/v1/projects/demo-stripe-kit:securityRules`;
const SHIPPED = readFileSync('firestore.rules', 'utf8');
const FINAL_DENY = '    match /{document=**}';

/** The fenced example of a page that holds `marker`, exactly one. */
function example(page: string, marker: string): string {
  const blocks = [...readFileSync(page, 'utf8').matchAll(/```\n(match [\s\S]*?)```/g)]
    .map((found) => found[1] ?? '')
    .filter((block) => block.includes(marker));
  if (blocks.length !== 1) throw new Error(`${page} should hold one example with ${marker}`);
  return blocks[0] ?? '';
}
const withExample = (block: string): string => {
  const at = SHIPPED.indexOf(FINAL_DENY);
  expect(at).toBeGreaterThan(0);
  return `${SHIPPED.slice(0, at)}${block}\n${SHIPPED.slice(at)}`;
};

const b64 = (o: unknown): string => Buffer.from(JSON.stringify(o)).toString('base64url');
const token = (uid: string, claims: Record<string, unknown> = {}): string =>
  `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ user_id: uid, sub: uid, aud: 'demo-stripe-kit', iss: 'https://securetoken.google.com/demo-stripe-kit', ...claims })}.`;

async function loadRules(content: string): Promise<void> {
  const res = await fetch(RULES_URL, {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content }] } }),
  });
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`the emulator did not take the rules: ${String(res.status)}`);
}
async function call(method: string, path: string, bearer: string | null, body?: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (bearer !== null) headers['authorization'] = `Bearer ${bearer}`;
  const res = await fetch(`${BASE}/${path}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  await res.arrayBuffer();
  return res.status;
}

describe('the rules examples of the documentation, on the emulator', () => {
  afterAll(async () => {
    await loadRules(SHIPPED);
  });

  it('the entitlement record: closed by the shipped rules, and with the opt-in example a user reads only their own document and writes nothing', async () => {
    const db = emulatorDb();
    const id = `user_${uniqueCollection('e')}`;
    await db
      .collection('stripeEntitlements')
      .doc(id)
      .set({ customerId: 'cus_test_1', features: ['pro'] });
    await loadRules(SHIPPED);
    expect(await call('GET', `stripeEntitlements/${id}`, token(id))).toBe(403);
    await loadRules(withExample(example('docs/function-kit.md', 'stripeEntitlements')));
    expect(await call('GET', `stripeEntitlements/${id}`, token(id))).toBe(200);
    expect(await call('GET', `stripeEntitlements/${id}`, token('user_other'))).toBe(403);
    expect(await call('GET', `stripeEntitlements/${id}`, null)).toBe(403);
    expect(await call('GET', 'stripeEntitlements', token(id))).toBe(403);
    const fields = { fields: { features: { arrayValue: { values: [] } } } };
    expect(
      await call(
        'PATCH',
        `stripeEntitlements/${id}?updateMask.fieldPaths=features`,
        token(id),
        fields,
      ),
    ).toBe(403);
    expect(await call('DELETE', `stripeEntitlements/${id}`, token(id))).toBe(403);
    expect((await db.collection('stripeEntitlements').doc(id).get()).data()?.['features']).toEqual([
      'pro',
    ]);
  });

  it('the claim that is true: read with the claim true, refused without it, with a plan name, or when signed out', async () => {
    await emulatorDb().collection('premium').doc('page').set({ text: 'paid' });
    await loadRules(withExample(example('docs/installation-guide.md', '== true')));
    expect(await call('GET', 'premium/page', token('user_a', { subscription: true }))).toBe(200);
    expect(await call('GET', 'premium/page', token('user_a'))).toBe(403);
    expect(await call('GET', 'premium/page', token('user_a', { subscription: 'pro' }))).toBe(403);
    expect(await call('GET', 'premium/page', null)).toBe(403);
    expect(
      await call('PATCH', 'premium/page', token('user_a', { subscription: true }), { fields: {} }),
    ).toBe(403);
  });

  it('the plan name: read with a listed name, refused with another name, with true, without a claim, or when signed out', async () => {
    await emulatorDb().collection('premium').doc('page').set({ text: 'paid' });
    await loadRules(withExample(example('docs/installation-guide.md', ' in [')));
    expect(await call('GET', 'premium/page', token('user_a', { subscription: 'pro' }))).toBe(200);
    expect(await call('GET', 'premium/page', token('user_a', { subscription: 'team' }))).toBe(200);
    expect(await call('GET', 'premium/page', token('user_a', { subscription: 'free' }))).toBe(403);
    expect(await call('GET', 'premium/page', token('user_a', { subscription: true }))).toBe(403);
    expect(await call('GET', 'premium/page', token('user_a'))).toBe(403);
    expect(await call('GET', 'premium/page', null)).toBe(403);
  });
});
