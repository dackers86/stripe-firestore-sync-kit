import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as kit from '../src/index.js';
// @ts-expect-error -- a plain script with no type declarations
import { runDoctor } from '../scripts/doctor.mjs';
// @ts-expect-error -- a plain script with no type declarations
import { run as smokeCheckout } from '../scripts/smoke-checkout.mjs';
// @ts-expect-error -- a plain script with no type declarations
import { run as checkWebhookEndpoint } from '../scripts/check-webhook-endpoint.mjs';
// @ts-expect-error -- a plain script with no type declarations
import { checkPrerequisites } from '../scripts/test-integration.mjs';
import { run as tagCustomers } from '../scripts/tag-customers.mjs';
import { integrationKey } from './integration/support.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

/** Key-shaped fakes built at run time, so no key-shaped literal sits in the repository. */
const fake = (kind: string, mode: string): string =>
  [kind, mode, 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');
const NOT_TEST_SECRET = [fake('sk', 'live'), fake('rk', 'live'), fake('rk', 'test')];

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('what writes to Stripe takes a test-mode secret key only', () => {
  it.each(NOT_TEST_SECRET)('the integration run refuses %#, before anything starts', (key) => {
    const verdict = (
      checkPrerequisites as (input: object) => {
        run: boolean;
        exitCode: number;
        messages: string[];
      }
    )({ env: { STRIPE_TEST_SECRET_KEY: key }, stripeCli: true, java: true });
    expect(verdict).toMatchObject({ run: false, exitCode: 2 });
    expect(verdict.messages.join(' ')).not.toContain(key);
  });

  it.each(NOT_TEST_SECRET)('the integration tests refuse %# when run on their own', (key) => {
    vi.stubEnv('STRIPE_TEST_SECRET_KEY', key);
    expect(() => integrationKey()).toThrow('test-mode secret key');
    expect(() => integrationKey()).not.toThrow(key);
  });

  it.each(NOT_TEST_SECRET)('the checkout smoke run refuses %#, before any client', async (key) => {
    for (const args of [
      ['--run', '--create-test-price'],
      ['--run', '--price', 'price_1'],
    ]) {
      const made = vi.fn();
      const lines: string[] = [];
      const code = await (smokeCheckout as (input: object) => Promise<number>)({
        args,
        env: { STRIPE_SECRET_KEY: key },
        out: (line: string) => lines.push(line),
        importKit: made,
        makeStripe: made,
      });
      expect(code).toBe(2);
      expect(lines).toEqual(['smoke: refused (not_test_key)']);
      expect(made).not.toHaveBeenCalled();
    }
  });
});

describe('the customer tagging script writes with a live key only when told twice', () => {
  it.each([fake('sk', 'live'), fake('rk', 'live'), 'pk_test_short', ''])(
    'refuses %# without --allow-live, before any client',
    async (key) => {
      const open = vi.fn();
      const lines: string[] = [];
      const code = await tagCustomers({
        args: ['--project', 'demo', '--metadata', '{"app":"mine"}', '--write'],
        env: { STRIPE_API_KEY: key },
        out: (line) => lines.push(line),
        open,
      });
      expect(code).toBe(2);
      expect(lines.join(' ')).not.toContain(key === '' ? 'sk_' : key);
      expect(open).not.toHaveBeenCalled();
    },
  );
});

describe('the endpoint check reads with a restricted key only', () => {
  it.each([fake('sk', 'live'), fake('sk', 'test'), 'rk_test_short', ''])(
    'refuses %#, before any request',
    async (key) => {
      const fetched = vi.fn();
      const result = await (
        checkWebhookEndpoint as (
          args: string[],
          env: object,
          fetcher: object,
        ) => Promise<{ code: number; lines: string[] }>
      )(
        ['--parts', 'createPaymentHandlers', '--url', 'https://example.com/hook'],
        { STRIPE_WEBHOOK_CHECK_KEY: key },
        fetched,
      );
      expect(result.code).toBe(2);
      expect(result.lines.join(' ')).not.toContain(key === '' ? 'sk_' : key);
      expect(fetched).not.toHaveBeenCalled();
    },
  );
});

describe('the setup check', () => {
  it.each([
    [fake('sk', 'live'), 'FAIL api_key', 'live-mode key'],
    [fake('rk', 'live'), 'FAIL api_key', 'live-mode key'],
    [fake('rk', 'test'), 'FAIL api_key', 'restricted test-mode key'],
    [fake('sk', 'test'), 'ok api_key', 'test-mode secret key'],
  ])('says which mode it saw and makes no request to Stripe (%#)', async (key, line, mode) => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const clients = vi.fn();
    const factory = Object.fromEntries(
      Object.entries(kit).map(([name, value]) => [
        name,
        /^create\w*(StripeClient|StripeSubscriptionSource|StripeEventsApi)$/.test(name)
          ? clients
          : value,
      ]),
    );
    const lines: string[] = [];
    await (runDoctor as (input: object) => Promise<number>)({
      env: { STRIPE_TEST_SECRET_KEY: key },
      exists: () => true,
      factory,
      out: (text: string) => lines.push(text),
    });
    expect(lines.find((text) => text.includes(' api_key '))).toMatch(
      new RegExp(`^${line} .*${mode}`),
    );
    expect(lines.join('\n')).not.toContain(key);
    expect(clients).not.toHaveBeenCalled();
    expect(fetched.mock.calls.length).toBeGreaterThan(0); // its own local webhook check
    for (const [url] of fetched.mock.calls) {
      expect(url as string).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
    }
  });
});

describe('the scripts and checks of the repository', () => {
  const scripts = readdirSync(resolve(root, 'scripts')).filter(
    (name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'),
  );

  it('only the guarded commands can reach Stripe: a new one must be added here with its refusal', () => {
    const reaches =
      /new Stripe\(|import\(\s*'stripe'\s*\)|from 'stripe'|api\.stripe\.com|(?:spawn|spawnSync|execFile|execFileSync)\(\s*'stripe'|create\w*StripeClient\(/;
    expect(scripts.filter((name) => reaches.test(read(`scripts/${name}`)))).toEqual([
      'check-webhook-endpoint.mjs',
      'smoke-checkout.mjs',
      'tag-customers.mjs',
      'test-integration.mjs',
    ]);
  });

  it('the integration tests read the key in one place, behind the test-key guard', () => {
    const files = readdirSync(resolve(root, 'test/integration')).filter((n) => n.endsWith('.ts'));
    const readers = files.filter((name) =>
      /env(?:\[['"]|\.)STRIPE_/.test(read(`test/integration/${name}`)),
    );
    expect(readers).toEqual(['support.ts']);
  });

  it('need no live key: no workflow and no package script names a Stripe key, except the test-mode secret of the weekly integration run', () => {
    const workflows = readdirSync(resolve(root, '.github/workflows'));
    const files = [
      ['package.json', read('package.json')],
      ...workflows.map((name) => [name, read(`.github/workflows/${name}`)] as const),
    ];
    for (const [name, text] of files) {
      // no live key or live name anywhere
      expect(text, name).not.toMatch(/(?:sk|rk)_live_|STRIPE_\w*LIVE/i);
      // only the integration run names a key, and only its test-mode secret
      if (name === 'integration-tests.yml') {
        expect([...new Set(text.match(/STRIPE_\w*KEY/g) ?? [])], name).toEqual([
          'STRIPE_TEST_SECRET_KEY',
        ]);
      } else {
        expect(text, name).not.toMatch(/STRIPE_\w*KEY/);
      }
    }
  });
});
