#!/usr/bin/env node
// Local smoke server for the webhook handler. It runs the REAL handler (the built package) with the in-memory store on 127.0.0.1,
// so events forwarded by the Stripe CLI (`stripe listen --forward-to ...`) can be tried end to end without Firestore, a deployment or a key.
//
// It prints ONLY a request counter, the status, a fixed code, the event id and the event type name, and a final summary of counts.
// Never a header, a signature, a body, a secret or any value from inside an event. The signing secret comes from ONE environment variable
// of this process (SMOKE_WEBHOOK_SECRET) and is kept in memory: it is never written to a file or printed.
// Test mode only: the handler refuses live-mode events. Written from Node's public `http` and `crypto` APIs.
import { createHmac, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

/** The event types the kit is built for (design section 2); each gets a no-op handler here, so the outcome reads "applied". */
export const HANDLED_TYPES = [
  'checkout.session.completed',
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'invoice.paid',
  'invoice.payment_failed',
  'payment_intent.succeeded',
];

const SECRET_SHAPE = /^whsec_[A-Za-z0-9_+/=-]{8,200}$/;
const READ_LIMIT = 2 * 1024 * 1024;

function statusText(response) {
  const body = response.body;
  if (typeof body.error === 'string') return body.error;
  if (body.duplicate === true) return 'duplicate';
  return typeof body.outcome === 'string' ? body.outcome : 'ok';
}

function bump(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

/**
 * Starts the server. `factory` is `{ createWebhookHandler, createMemoryEventStore }` from the built package (the tests pass the source).
 * Options: secret (whsec_...), port (0 = any), out (a function that receives each output line), path (default /webhook),
 * selfChecks (after the FIRST verified event, replay it, tamper with it, use a wrong secret, and re-sign a live-mode copy: counts only).
 */
export async function startSmokeServer({
  factory,
  secret,
  port = 4242,
  out = console.log,
  path = '/webhook',
  selfChecks = false,
}) {
  if (typeof secret !== 'string' || !SECRET_SHAPE.test(secret)) {
    throw new Error(
      'SMOKE_WEBHOOK_SECRET must hold a webhook signing secret (whsec_...); its value is never printed',
    );
  }
  const handlers = Object.fromEntries(HANDLED_TYPES.map((type) => [type, () => Promise.resolve()]));
  let lastLog = {};
  const handle = factory.createWebhookHandler({
    endpointSecret: secret,
    store: factory.createMemoryEventStore(),
    handlers,
    log: (entry) => {
      lastLog = entry;
    },
  });

  const stats = {
    requests: 0,
    byStatus: {},
    byCode: {},
    byType: {},
    verified: 0,
    selfChecks: null,
  };
  let firstVerified = null;
  let selfChecksDone = false;

  async function runSelfChecks(verified) {
    const wrongSecret = `whsec_${randomBytes(16).toString('hex')}`;
    const other = factory.createWebhookHandler({
      endpointSecret: wrongSecret,
      store: factory.createMemoryEventStore(),
      handlers,
    });
    const once = async (h, req) => {
      const r = await h(req);
      return `${String(r.status)} ${statusText(r)}`;
    };
    const live = Buffer.from(
      JSON.stringify({ ...JSON.parse(verified.rawBody.toString('utf8')), livemode: true }),
      'utf8',
    );
    const t = Math.floor(Date.now() / 1000);
    const liveHeader = `t=${String(t)},v1=${createHmac('sha256', secret)
      .update(`${String(t)}.`)
      .update(live)
      .digest('hex')}`;
    stats.selfChecks = {
      replay: await once(handle, verified),
      tampered: await once(handle, {
        ...verified,
        rawBody: Buffer.concat([verified.rawBody, Buffer.from(' ')]),
      }),
      wrong_secret: await once(other, verified),
      live_event: await once(handle, {
        method: 'POST',
        headers: { 'stripe-signature': liveHeader },
        rawBody: live,
      }),
    };
    out(
      `self-checks: ${Object.entries(stats.selfChecks)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}`,
    );
  }

  const server = createServer((req, res) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > READ_LIMIT) tooBig = true;
      else chunks.push(chunk);
    });
    req.on('end', async () => {
      stats.requests += 1;
      const n = stats.requests;
      let status = 404;
      let code = 'not_found';
      let payload = { error: 'not_found' };
      lastLog = {};
      if (req.url === path) {
        if (tooBig) {
          status = 413;
          code = 'body_too_large';
          payload = { error: code };
        } else {
          const request = {
            method: req.method ?? '',
            headers: req.headers,
            rawBody: Buffer.concat(chunks),
          };
          const response = await handle(request);
          status = response.status;
          payload = response.body;
          code = statusText(response);
          if (status === 200) {
            stats.verified += 1;
            if (firstVerified === null && code !== 'duplicate') firstVerified = request;
            if (selfChecks && !selfChecksDone && firstVerified !== null) {
              selfChecksDone = true;
              await runSelfChecks(firstVerified);
            }
          }
        }
      }
      bump(stats.byStatus, status);
      bump(stats.byCode, code);
      if (typeof lastLog.type === 'string') bump(stats.byType, lastLog.type);
      out(
        `request ${String(n)}: ${String(status)} ${code}${typeof lastLog.eventId === 'string' ? ` ${lastLog.eventId} ${lastLog.type ?? ''}`.trimEnd() : ''}`,
      );
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(payload));
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const address = server.address();
  return {
    address: '127.0.0.1',
    port: typeof address === 'object' && address !== null ? address.port : port,
    summary: () => JSON.parse(JSON.stringify(stats)),
    close: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

async function main() {
  const secret = process.env['SMOKE_WEBHOOK_SECRET'];
  const portArg = process.argv.indexOf('--port');
  const port = portArg > 0 ? Number(process.argv[portArg + 1]) : 4242;
  let factory;
  try {
    factory = await import('../dist/index.js');
  } catch {
    console.error('the built package is missing: run `npm run build` first');
    process.exit(1);
  }
  const running = await startSmokeServer({
    factory,
    secret,
    port,
    selfChecks: process.argv.includes('--self-checks'),
  });
  console.log(
    `listening on 127.0.0.1:${String(running.port)}/webhook (test mode, in-memory store); Ctrl-C prints the summary`,
  );
  process.on('SIGINT', () => {
    const s = running.summary();
    console.log(
      `summary: requests=${String(s.requests)} verified=${String(s.verified)} byStatus=${JSON.stringify(s.byStatus)} byCode=${JSON.stringify(s.byCode)} byType=${JSON.stringify(s.byType)}`,
    );
    process.exit(0);
  });
}

if (process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : 'smoke server failed');
    process.exit(1);
  });
}
