import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { deleteApp, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_SECRET, eventBody, header } from '../support/sign.js';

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
process.env['STRIPE_TEST_KEY'] = 'sk_test_' + 'emulatorfake0000000000';
process.env['STRIPE_WEBHOOK_SECRET'] = FAKE_SECRET;

function rewrite(code: string, name: string): string {
  return code
    .replace("'stripe-firestore-sync-kit'", "'../../../src/index.js'")
    .replace(/\/\/ name:.*$/m, `// ${name}`);
}

async function runSample(name: string, code: string) {
  for (const app of getApps()) await deleteApp(app);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${name}.ts`);
  writeFileSync(file, rewrite(code, name));
  const mod = (await import(/* @vite-ignore */ file)) as {
    stripeWebhook: (req: unknown, res: unknown) => unknown;
  };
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
  const record = await getFirestore().collection('stripeEvents').doc(id).get();
  return { status: reply.status, outcome: record.data()?.['outcome'] as string | undefined };
}

const SAMPLES = {
  'readme-usage': sampleAfter(readme, '## Usage'),
  'guide-wiring': sampleAfter(guide, '## 5. Wiring'),
};

describe('the webhook samples against the Firestore emulator', () => {
  for (const [name, code] of Object.entries(SAMPLES)) {
    it(`${name} answers a signed event and writes its record`, { timeout: 60_000 }, async () => {
      const result = await runSample(name, code);
      expect(result.status).toBe(200);
      expect(result.outcome).toBe('skipped');
    });
  }

  afterAll(async () => {
    for (const app of getApps()) await deleteApp(app);
    rmSync(dir, { recursive: true, force: true });
  });
});
