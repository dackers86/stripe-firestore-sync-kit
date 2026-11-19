import { createHmac } from 'node:crypto';
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryEventStore, createWebhookHandler } from '../src/index.js';
import { HANDLED_TYPES, startSmokeServer } from '../scripts/smoke-server.mjs';

const SECRET = ['whsec', 'smoketest', Math.random().toString(36).slice(2, 14).padEnd(12, 'x')].join(
  '_',
);
const OTHER = ['whsec', 'othersecret', 'abcdefghijklm'].join('_');
const factory = { createWebhookHandler, createMemoryEventStore };

function sign(secret, timestamp, body) {
  return createHmac('sha256', secret)
    .update(`${String(timestamp)}.`)
    .update(body)
    .digest('hex');
}

function eventBody(overrides = {}) {
  return JSON.stringify({
    id: 'evt_smoke_0001',
    object: 'event',
    type: 'checkout.session.completed',
    livemode: false,
    data: {
      object: { id: 'cs_test_1', customer_email: 'person@example.invalid', amount_total: 4200 },
    },
    ...overrides,
  });
}

function post(port, body, headers, method = 'POST', path = '/webhook') {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method,
        headers: { 'content-type': 'application/json', ...headers },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const signed = (body, secret = SECRET) => {
  const t = Math.floor(Date.now() / 1000);
  return { 'stripe-signature': `t=${String(t)},v1=${sign(secret, t, body)}` };
};

let running;
afterEach(async () => {
  if (running) await running.close();
  running = undefined;
});

async function start(options = {}) {
  const lines = [];
  running = await startSmokeServer({
    factory,
    secret: SECRET,
    port: 0,
    out: (l) => lines.push(l),
    ...options,
  });
  return { lines, port: running.port };
}

describe('smoke server', () => {
  it('listens on loopback only and hands out its port', async () => {
    const { port } = await start();
    expect(port).toBeGreaterThan(0);
    expect(running.address).toBe('127.0.0.1');
  });

  it('applies a signed event of a handled type and prints only a counter, the event id and the type', async () => {
    const { port, lines } = await start();
    const res = await post(port, eventBody(), signed(eventBody()));
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ received: true, outcome: 'applied' });
    expect(lines).toEqual(['request 1: 200 applied evt_smoke_0001 checkout.session.completed']);
  });

  it('handles the event types the kit is built for and skips others', async () => {
    const { port } = await start();
    for (const type of HANDLED_TYPES) {
      const body = eventBody({ id: `evt_${type.replaceAll('.', '_')}`, type });
      expect(JSON.parse((await post(port, body, signed(body))).body).outcome, type).toBe('applied');
    }
    const other = eventBody({ id: 'evt_other_1', type: 'charge.refunded' });
    expect(JSON.parse((await post(port, other, signed(other))).body).outcome).toBe('skipped');
  });

  it('answers a repeat of the same event id with 200 duplicate', async () => {
    const { port, lines } = await start();
    const body = eventBody();
    await post(port, body, signed(body));
    const again = await post(port, body, signed(body));
    expect(again.status).toBe(200);
    expect(JSON.parse(again.body)).toEqual({ received: true, duplicate: true });
    expect(lines[1]).toBe('request 2: 200 duplicate evt_smoke_0001 checkout.session.completed');
  });

  it('refuses a tampered body, a wrong secret, a missing header and a GET with a fixed code', async () => {
    const { port, lines } = await start();
    const body = eventBody();
    expect((await post(port, `${body} `, signed(body))).status).toBe(400);
    expect((await post(port, body, signed(body, OTHER))).status).toBe(400);
    expect((await post(port, body, {})).status).toBe(400);
    expect((await post(port, '', {}, 'GET')).status).toBe(405);
    expect(lines).toEqual([
      'request 1: 400 no_match',
      'request 2: 400 no_match',
      'request 3: 400 missing_header',
      'request 4: 405 method_not_allowed',
    ]);
  });

  it('answers 404 to any other path without calling the handler', async () => {
    const { port, lines } = await start();
    const body = eventBody();
    expect((await post(port, body, signed(body), 'POST', '/other')).status).toBe(404);
    expect(lines).toEqual(['request 1: 404 not_found']);
  });

  it('never prints the secret, a signature, a header, the body or anything from inside it', async () => {
    const { port, lines } = await start({ selfChecks: true });
    const body = eventBody();
    const headers = signed(body);
    await post(port, body, headers);
    await post(port, `${body} `, headers);
    await post(port, body, signed(body, OTHER));
    const summary = running.summary();
    const text = [...lines, JSON.stringify(summary)].join('\n');
    for (const bad of [
      SECRET,
      OTHER,
      headers['stripe-signature'],
      headers['stripe-signature'].split('v1=')[1],
      'person@example',
      '4200',
      'cs_test_1',
      'customer_email',
      'whsec_',
    ]) {
      expect(text, bad).not.toContain(bad);
    }
    expect(text).not.toMatch(/sk_(test|live)_|v1=|t=\d{6,}/);
  });

  it('keeps a running summary of counts by status and by event type, nothing else', async () => {
    const { port } = await start();
    const a = eventBody();
    const b = eventBody({ id: 'evt_smoke_0002', type: 'customer.subscription.created' });
    await post(port, a, signed(a));
    await post(port, a, signed(a));
    await post(port, b, signed(b));
    await post(port, `${a} `, signed(a));
    expect(running.summary()).toEqual({
      requests: 4,
      byStatus: { 200: 3, 400: 1 },
      byCode: { applied: 2, duplicate: 1, no_match: 1 },
      byType: { 'checkout.session.completed': 2, 'customer.subscription.created': 1 },
      verified: 3,
      selfChecks: null,
    });
  });

  it('runs the self-checks once after the first verified event: replay, tampered, wrong secret and a live-mode event', async () => {
    const { port, lines } = await start({ selfChecks: true });
    const body = eventBody();
    await post(port, body, signed(body));
    const checks = running.summary().selfChecks;
    expect(checks).toEqual({
      replay: '200 duplicate',
      tampered: '400 no_match',
      wrong_secret: '400 no_match',
      live_event: '400 live_event_refused',
    });
    expect(lines.filter((l) => l.startsWith('self-checks')).length).toBe(1);
    const second = eventBody({ id: 'evt_smoke_0002' });
    await post(port, second, signed(second));
    expect(lines.filter((l) => l.startsWith('self-checks')).length).toBe(1);
  });

  it('does not run the self-checks for a request that was not verified', async () => {
    const { port } = await start({ selfChecks: true });
    await post(port, eventBody(), signed(eventBody(), OTHER));
    expect(running.summary().selfChecks).toBeNull();
  });

  it('refuses to start without a webhook signing secret and does not echo what it was given', async () => {
    const bad = 'not-a-secret-value-123';
    let message = '';
    try {
      running = await startSmokeServer({ factory, secret: bad, port: 0, out: () => undefined });
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain('SMOKE_WEBHOOK_SECRET');
    expect(message).not.toContain(bad);
    running = undefined;
  });
});
