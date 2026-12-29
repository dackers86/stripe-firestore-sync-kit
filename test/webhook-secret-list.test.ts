import { describe, expect, it } from 'vitest';
import { createMemoryEventStore } from '../src/webhook/memory-store.js';
import { createWebhookFunction } from '../src/webhook/function.js';
import {
  createWebhookHandler,
  defineWebhookConfig,
  type LogEntry,
  type WebhookRequest,
} from '../src/webhook/handler.js';
import { signingSecrets } from '../src/kit/settings.js';
import { FAKE_SECRET, eventBody, header } from './support/sign.js';

const NOW_MS = Date.parse('2026-12-29T12:00:00Z');
const NOW_S = Math.floor(NOW_MS / 1000);
const OLD_SECRET = `${FAKE_SECRET}_old`;
const OTHER_SECRET = `${FAKE_SECRET}_other`;

function setup(endpointSecret: string | readonly string[]) {
  const store = createMemoryEventStore();
  const logs: LogEntry[] = [];
  const handle = createWebhookHandler({
    endpointSecret,
    store,
    now: () => NOW_MS,
    log: (entry) => logs.push(entry),
  });
  return { handle, logs, store };
}

function signedWith(secret: string, signedAt = NOW_S, id = 'evt_test_0001'): WebhookRequest {
  const body = eventBody({ id });
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(secret, signedAt, body) },
    rawBody: body,
  };
}

describe('a list of endpoint secrets', () => {
  it('still accepts one secret, given as a text or as a list of one', async () => {
    for (const secret of [FAKE_SECRET, [FAKE_SECRET]]) {
      const { handle } = setup(secret);
      expect((await handle(signedWith(FAKE_SECRET))).status).toBe(200);
      expect(await handle(signedWith(OTHER_SECRET))).toEqual({
        status: 400,
        body: { error: 'no_match' },
      });
    }
  });

  it('accepts a request signed with either secret of the list, and records each event once', async () => {
    const { handle, store } = setup([FAKE_SECRET, OLD_SECRET]);
    expect((await handle(signedWith(FAKE_SECRET, NOW_S, 'evt_test_0001'))).status).toBe(200);
    expect((await handle(signedWith(OLD_SECRET, NOW_S, 'evt_test_0002'))).status).toBe(200);
    expect(store.size()).toBe(2);
  });

  it('refuses a request signed with another secret, and records nothing', async () => {
    const { handle, store } = setup([FAKE_SECRET, OLD_SECRET]);
    expect(await handle(signedWith(OTHER_SECRET))).toEqual({
      status: 400,
      body: { error: 'no_match' },
    });
    expect(store.size()).toBe(0);
  });

  it('keeps the age check for every secret of the list', async () => {
    const { handle, store } = setup([FAKE_SECRET, OLD_SECRET]);
    expect(await handle(signedWith(OLD_SECRET, NOW_S - 3600))).toEqual({
      status: 400,
      body: { error: 'stale' },
    });
    expect(store.size()).toBe(0);
  });

  it('refuses an empty list, a list with a value that is not a signing secret, and more than five', () => {
    const store = createMemoryEventStore();
    for (const bad of [
      [],
      [FAKE_SECRET, 'sk_not_a_secret'],
      Array.from({ length: 6 }, () => FAKE_SECRET),
    ]) {
      expect(() => defineWebhookConfig({ endpointSecret: bad, store })).toThrow(
        'endpointSecret is not a webhook signing secret',
      );
    }
  });

  it('never repeats a secret in the refusal', () => {
    const store = createMemoryEventStore();
    try {
      defineWebhookConfig({ endpointSecret: [FAKE_SECRET, 'whsec_x'], store });
      expect.unreachable();
    } catch (failure) {
      expect(String(failure)).not.toContain(FAKE_SECRET);
    }
  });

  it('works through the function wrapper, with a function that returns the list', async () => {
    const answers: { status: number; body: unknown }[] = [];
    const run = createWebhookFunction({
      endpointSecret: () => [FAKE_SECRET, OLD_SECRET],
      store: createMemoryEventStore(),
      now: () => NOW_MS,
    });
    const rawRequest = signedWith(OLD_SECRET);
    let status = 0;
    const response = {
      status(code: number) {
        status = code;
        return response;
      },
      json(body: unknown) {
        answers.push({ status, body });
      },
    };
    await run(
      { method: 'POST', headers: rawRequest.headers, rawBody: rawRequest.rawBody },
      response,
    );
    expect(answers[0]?.status).toBe(200);
  });
});

describe('the kit setting STRIPE_WEBHOOK_SECRET', () => {
  it('reads one secret, or several separated by spaces, commas or line breaks', () => {
    expect(signingSecrets(FAKE_SECRET)).toEqual([FAKE_SECRET]);
    expect(signingSecrets(`${FAKE_SECRET} ${OLD_SECRET}`)).toEqual([FAKE_SECRET, OLD_SECRET]);
    expect(signingSecrets(`${FAKE_SECRET},${OLD_SECRET}\n`)).toEqual([FAKE_SECRET, OLD_SECRET]);
    expect(signingSecrets('')).toEqual([]);
  });
});
