import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

/*
 * The packed package as an install of the kit runs it. The build is packed with its shrinkwrap, put into the source folder that
 * `firebase functions:kits:install` writes (the wrapper from the pinned firebase-tools templates, by `scripts/kit-bundle.mjs`), and installed
 * without the network. As with the published shrinkwrap, firebase-admin and firebase-functions are installed inside the package's own
 * node_modules. The wrapper is built and loaded, and both callable functions are called over HTTP with the ID token of a user signed up
 * on the Auth emulator, so that firebase-functions checks the token as it does when deployed, and the kit reads the Firestore emulator.
 */
const ROOT = process.cwd();
const PACKAGE = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { name: string };
const PROJECT = 'demo-stripe-kit';
const NESTED = ['firebase-admin', 'firebase-functions'];

const run = (command: string, args: string[], cwd: string): string =>
  execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Signs a new user up on the Auth emulator and resolves the user's ID token. */
async function signUp(email: string): Promise<string> {
  const host = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
  if (host === undefined) throw new Error('run these tests with npm run test:emulator');
  const response = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: randomUUID(), returnSecureToken: true }),
    },
  );
  const body = (await response.json()) as { idToken?: string };
  if (!response.ok || body.idToken === undefined)
    throw new Error(`the Auth emulator did not sign the user up: ${String(response.status)}`);
  return body.idToken;
}

type Handler = (request: object, response: object) => unknown;
interface Answer {
  status: number;
  body: { result?: unknown; error?: { status?: string; message?: string } };
}

/** Calls a callable function the way its HTTP endpoint is called, as a signed-in user, and resolves its answer. */
function call(handler: Handler, idToken: string, data: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const body = { data };
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      authorization: `Bearer ${idToken}`,
    };
    const header = (name: string): string | undefined => headers[name.toLowerCase()];
    const request = {
      method: 'POST',
      url: '/',
      headers,
      body,
      rawBody: Buffer.from(JSON.stringify(body)),
      header,
      get: header,
    };
    const sent: Record<string, unknown> = {};
    const finish = (payload: unknown) => {
      const text = Buffer.isBuffer(payload) ? payload.toString() : payload;
      resolve({
        status: response.statusCode,
        body: (typeof text === 'string' ? JSON.parse(text) : text) as Answer['body'],
      });
    };
    const response = {
      statusCode: 200,
      headersSent: false,
      status(code: number) {
        response.statusCode = code;
        return response;
      },
      setHeader(name: string, value: unknown) {
        sent[name.toLowerCase()] = value;
      },
      getHeader: (name: string) => sent[name.toLowerCase()],
      removeHeader(name: string) {
        // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
        delete sent[name.toLowerCase()];
      },
      set(name: string, value: unknown) {
        sent[name.toLowerCase()] = value;
        return response;
      },
      vary: () => response,
      on: () => response,
      once: () => response,
      send: (payload: unknown) => {
        finish(payload);
        return response;
      },
      json: (payload: unknown) => {
        finish(payload);
        return response;
      },
      end: (payload?: unknown) => {
        finish(payload ?? '{}');
        return response;
      },
    };
    Promise.resolve(handler(request, response)).catch(reject);
  });
}

let work = '';
let kit: Record<string, Handler> = {};
const saved = { ...process.env };

beforeAll(() => {
  if (
    process.env['FIRESTORE_EMULATOR_HOST'] === undefined ||
    process.env['FIREBASE_AUTH_EMULATOR_HOST'] === undefined
  ) {
    throw new Error('run these tests with npm run test:emulator');
  }
  work = mkdtempSync(join(tmpdir(), 'packed-kit-'));
  const folder = join(work, 'source');
  run('npm', ['run', 'build'], ROOT);
  try {
    // the published package carries the shrinkwrap that kit:shrinkwrap writes
    run('node', ['scripts/kit-shrinkwrap.mjs'], ROOT);
    run('node', ['scripts/kit-bundle.mjs', folder], ROOT);
  } finally {
    rmSync(join(ROOT, 'npm-shrinkwrap.json'), { force: true });
  }
  const lockPath = join(folder, 'package-lock.json');
  const lock = JSON.parse(readFileSync(lockPath, 'utf8')) as {
    packages: Record<string, object | undefined>;
  };
  // each nested copy takes the packages nested under it as well
  for (const name of NESTED) {
    const top = `node_modules/${name}`;
    for (const [path, entry] of Object.entries(lock.packages)) {
      if (path === top || path.startsWith(`${top}/`)) {
        lock.packages[`node_modules/${PACKAGE.name}/${path}`] = { ...entry };
      }
    }
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  run('npm', ['ci', '--offline', '--ignore-scripts', '--no-audit', '--no-fund'], folder);
  run('npm', ['run', 'build'], folder);
  for (const name of NESTED) {
    expect(
      existsSync(join(folder, 'node_modules', PACKAGE.name, 'node_modules', name, 'package.json')),
    ).toBe(true);
  }
  // every setting the kit declares has a value, as in the .env file of a deployed instance
  Object.assign(process.env, {
    GCLOUD_PROJECT: PROJECT,
    METADATA_SERVER_DETECTION: 'none',
    FUNCTION_DEFAULT_REGION: 'us-central1',
    STRIPE_API_KEY: ['sk', 'test', 'packedkit000000000000000000'].join('_'),
    SUBSCRIPTION_PRICE_IDS: 'price_packed_kit',
    CHECKOUT_SUCCESS_URLS: 'https://app.example.com/done',
    CHECKOUT_CANCEL_URLS: 'https://app.example.com/cancel',
    PORTAL_RETURN_URLS: 'https://app.example.com/account',
    PAYMENT_PRICE_IDS: '',
    PORTAL_CONFIGURATION_ID: '',
    EVENT_RETENTION_DAYS: '30',
    ENFORCE_APP_CHECK: 'off',
    CALLABLE_MAX_INSTANCES: '10',
  });
  kit = createRequire(join(folder, 'package.json'))(join(folder, 'lib', 'index.js')) as Record<
    string,
    Handler
  >;
}, 300_000);

afterAll(() => {
  for (const key of Object.keys(process.env))
    if (!(key in saved)) Reflect.deleteProperty(process.env, key);
  if (work !== '') rmSync(work, { recursive: true, force: true });
});

describe('the packed kit as an install runs it', () => {
  it('answers a signed-in user of the portal function from the database: no customer yet', async () => {
    const answer = await call(
      kit['createPortalSession'] as Handler,
      await signUp(`${randomUUID()}@example.com`),
      {
        returnUrl: 'https://app.example.com/account',
      },
    );
    expect(answer.body.error?.status).toBe('FAILED_PRECONDITION');
    expect(answer.body.error?.message).toBe('no_customer');
  });

  it('answers a signed-in user of the checkout function: a price that is not listed is refused', async () => {
    const answer = await call(
      kit['createCheckoutSession'] as Handler,
      await signUp(`${randomUUID()}@example.com`),
      {
        priceId: 'price_not_listed',
        successUrl: 'https://app.example.com/done',
        cancelUrl: 'https://app.example.com/cancel',
      },
    );
    expect(answer.body.error?.status).toBe('FAILED_PRECONDITION');
    expect(answer.body.error?.message).toBe('price_not_allowed');
  });
});
