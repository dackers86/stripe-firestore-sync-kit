import { createHmac } from 'node:crypto';

/** Fake endpoint secret for tests only. Generated per module load; never a real value. */
export const FAKE_SECRET = `whsec_test_${createHmac('sha256', 'fixture-seed').update(String(Math.random())).digest('hex').slice(0, 32)}`;

/** An HMAC-SHA-256 hex digest of `<timestamp>.<body>` (the `signed_payload` string) with the given secret as the key. */
export function sign(secret: string, timestamp: number, rawBody: string | Uint8Array): string {
  const hmac = createHmac('sha256', secret);
  hmac.update(`${String(timestamp)}.`, 'utf8');
  hmac.update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody);
  return hmac.digest('hex');
}

/** A complete `Stripe-Signature` header value for a body, signed with the secret. */
export function header(
  secret: string,
  timestamp: number,
  rawBody: string | Uint8Array,
  extra: string[] = [],
): string {
  return [`t=${String(timestamp)}`, `v1=${sign(secret, timestamp, rawBody)}`, ...extra].join(',');
}

/** A minimal snapshot-event body in Stripe's public event shape. Fixtures carry no card or personal data. */
export function eventBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    id: 'evt_test_0001',
    object: 'event',
    type: 'customer.subscription.updated',
    livemode: false,
    created: 1_798_765_432,
    data: { object: { id: 'sub_test_0001', object: 'subscription', status: 'active' } },
    ...overrides,
  });
}
