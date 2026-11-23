// Hidden test: copied into the working copy as test/hidden-<id>.test.mjs only when the run is graded, so an agent never sees it.
import { describe, expect, it } from 'vitest';
import {
  createMemoryEventLedger,
  createMemoryEventQueue,
  createQueuedWebhookHandler,
} from '../src/index.ts';
import { FAKE_SECRET, eventBody, header } from './support/sign.ts';

const NOW_MS = Date.parse('2026-11-20T12:00:00Z');
const DAY_MS = 86_400_000;

describe('the ledger record of a queued event', () => {
  it('expires after it was received, by the configured number of days', async () => {
    const ledger = createMemoryEventLedger();
    const handle = createQueuedWebhookHandler({
      endpointSecret: FAKE_SECRET,
      ledger,
      queue: createMemoryEventQueue(),
      now: () => NOW_MS,
      ttlDays: 10,
    });
    const body = eventBody();
    const response = await handle({
      method: 'POST',
      headers: { 'stripe-signature': header(FAKE_SECRET, Math.floor(NOW_MS / 1000), body) },
      rawBody: body,
    });
    expect(response.status).toBe(200);
    const record = ledger.get(JSON.parse(body).id);
    expect(Date.parse(record.expiresAt) - Date.parse(record.receivedAt)).toBe(10 * DAY_MS);
  });
});
