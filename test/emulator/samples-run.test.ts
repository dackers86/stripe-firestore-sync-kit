import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';

/** What the queued sample enqueued, by queue name. The Cloud Tasks queue is replaced by this stand-in. */
const enqueued = vi.hoisted((): { queue: string; data: unknown }[] => []);
vi.mock('firebase-admin/functions', () => ({
  getFunctions: () => ({
    taskQueue: (queue: string) => ({
      // as a queue does, it keeps a JSON copy of the data
      enqueue: (data: unknown) =>
        Promise.resolve(void enqueued.push({ queue, data: JSON.parse(JSON.stringify(data)) })),
    }),
  }),
}));

// Each webhook sample from the README and the installation guide runs against the Firestore emulator: a signed request goes through
// the sample's own function, and the event record must be written to the emulator. Nothing reaches Stripe: the event type has no handler.
const root = join(import.meta.dirname, '..', '..');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const guide = readFileSync(join(root, 'docs', 'installation-guide.md'), 'utf8');
const dir = join(root, 'test', 'emulator', '.samples');

function sampleAfter(text: string, heading: string): string {
  const start = text.indexOf(heading);
  const open = text.indexOf('```ts\n', start);
  const close = text.indexOf('\n```', open + 6);
  return text.slice(open + 6, close);
}

// Environment the samples read through the secret parameters, with fake test values only.
process.env['GCLOUD_PROJECT'] = 'demo-stripe-kit';
process.env['STRIPE_KEY'] = 'sk_test_' + 'emulatorfake0000000000';
process.env['STRIPE_WEBHOOK_SECRET'] = FAKE_SECRET;
process.env['ERASED_MARK_KEY'] = 'made-up-erasure-key-for-tests';

function rewrite(code: string, name: string): string {
  return code
    .replace("'stripe-firestore-sync-kit'", "'../../../src/index.js'")
    .replace(/\/\/ name:.*$/m, `// ${name}`);
}

async function loadSample(name: string, code: string) {
  for (const app of getApps()) await deleteApp(app);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, rewrite(code, name));
  return (await import(/* @vite-ignore */ file)) as {
    stripeWebhook: (req: unknown, res: unknown) => unknown;
    stripeWorker?: { run(request: { data: unknown }): Promise<void> };
  };
}

/** Sends one signed event, of a type with no handler, to the endpoint of a loaded sample, and reads its record. */
async function deliver(name: string, mod: Awaited<ReturnType<typeof loadSample>>) {
  const id = `evt_sample_${name.replace(/\W/g, '_')}`;
  const body = eventBody({ id, type: 'some.future.event' });
  const headers = { 'stripe-signature': header(FAKE_SECRET, Math.floor(Date.now() / 1000), body) };
  const reply: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      reply.status = code;
      return res;
    },
    json(value: unknown) {
      reply.body = value;
      return res;
    },
    send(value: unknown) {
      reply.body = value;
      return res;
    },
    set() {
      return res;
    },
  };
  await mod.stripeWebhook(
    { method: 'POST', headers, rawBody: Buffer.from(body), body: undefined },
    res,
  );
  return { status: reply.status, body: reply.body, outcome: () => outcomeOf(id) };
}

async function outcomeOf(id: string) {
  const record = await getFirestore().collection('stripeEvents').doc(id).get();
  return record.data()?.['outcome'] as string | undefined;
}

const SAMPLES = {
  'readme-usage': sampleAfter(readme, '## Usage'),
  'guide-wiring': sampleAfter(guide, '## 5. Wiring'),
};

describe('the webhook samples against the Firestore emulator', () => {
  for (const [name, code] of Object.entries(SAMPLES)) {
    it(`${name} answers a signed event and writes its record`, { timeout: 60_000 }, async () => {
      const result = await deliver(name, await loadSample(name, code));
      expect(result.status).toBe(200);
      expect(await result.outcome()).toBe('skipped');
    });
  }

  it(
    'guide-queued records the event as queued, enqueues one job, and its worker finishes it',
    { timeout: 60_000 },
    async () => {
      const sample = sampleAfter(guide, '**Queued processing sample.**');
      const mod = await loadSample('guide-queued', sample);
      const result = await deliver('guide-queued', mod);
      expect(result).toMatchObject({ status: 200, body: { received: true, queued: true } });
      expect(await result.outcome()).toBe('queued');
      expect(enqueued).toHaveLength(1);
      expect(enqueued[0]?.queue).toBe('stripeWorker');
      await mod.stripeWorker?.run({ data: enqueued[0]?.data });
      expect(await result.outcome()).toBe('skipped');
    },
  );

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
    rmSync(dir, { recursive: true, force: true });
  });
});
