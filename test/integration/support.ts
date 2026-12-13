import type Stripe from 'stripe';
import { spawn, execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { promisify } from 'node:util';
import type { WebhookRequest, WebhookResponse } from '../../src/webhook/handler.js';

const run = promisify(execFile);

/** The metadata key that marks an object a test created, so a later run can find leftovers. */
export const TAG_KEY = 'kit_integration';
const LEFTOVER_AGE_S = 3_600;
/** The exact shape of a tag made by `runTag`; nothing else counts as a tag. */
const TAG_VALUE = /^kit-it-[a-f0-9]{12}$/;

/** A test-mode secret or restricted key. The library's `assertTestModeKey` takes a secret key only, so the suite has its own check. */
const TEST_KEY = /^(?:sk|rk)_test_[A-Za-z0-9]{8,200}$/;

/** The key for this run, from the environment only; undefined when the suite should skip. A key that is not a test key throws first. */
export function integrationKey(): string | undefined {
  const key = process.env['STRIPE_TEST_SECRET_KEY'];
  if (key === undefined || key === '') return undefined;
  if (!TEST_KEY.test(key))
    throw new TypeError('the Stripe API key must be a test-mode secret or restricted key');
  return key;
}

/** The environment variable that names one run of the whole integration suite: six hex characters, set by `npm run test:integration` for every test file. */
export const RUN_ID_ENV = 'KIT_IT_RUN_ID';
const RUN_ID = /^[a-f0-9]{6}$/;
const ownId = randomBytes(3).toString('hex'); // used when a file runs alone, with no run id from the command

/** The id of this run: from the environment when the command set one, else one id per process. */
export function runId(): string {
  const given = process.env[RUN_ID_ENV];
  return given !== undefined && RUN_ID.test(given) ? given : ownId;
}

/**
 * The collection of the user-to-customer mapping that the functions fixture writes. It carries the id of the run (the command passes the id to the
 * emulators too), so the fixture never touches the default `stripeCustomers` collection or another run's. `test/functions-fixture/index.cjs` builds the same name.
 */
export const fixtureCustomerCollection = (): string => `fixtureCustomers_${runId()}`;
/** The collections of the fixture's webhook function: the event records and the payments it writes. */
export const fixtureWebhookEvents = (): string => `fixtureWebhookEvents_${runId()}`;
export const fixtureWebhookPayments = (): string => `fixtureWebhookPayments_${runId()}`;

/** A tag that is different on every call. Its first six hex characters are the id of the run, so every object of one run can be told from another run's. */
export const runTag = (): string => `kit-it-${runId()}${randomBytes(3).toString('hex')}`;

/** True when the tag was made by `runTag` in the run with this id. */
export const isOfRun = (tag: string | undefined | null, id: string): boolean =>
  TAG_VALUE.test(tag ?? '') && (tag ?? '').startsWith(`kit-it-${id}`);

/** True for an object that carries a tag of exactly the shape `runTag` makes and was created more than an hour before `nowS` (seconds). */
export function isLeftover(
  object: { readonly metadata?: Readonly<Record<string, string>> | null; readonly created: number },
  nowS: number,
): boolean {
  return TAG_VALUE.test(object.metadata?.[TAG_KEY] ?? '') && nowS - object.created > LEFTOVER_AGE_S;
}

/** Steps that remove what a test created. `run` runs them newest first, runs all of them even when one fails, and names failed steps only. */
export function createCleanup() {
  const steps: { name: string; step: () => Promise<unknown> }[] = [];
  return {
    add(name: string, step: () => Promise<unknown>): void {
      steps.push({ name, step });
    },
    async run(): Promise<void> {
      const failed: string[] = [];
      for (const { name, step } of steps.splice(0).reverse()) {
        try {
          await step();
        } catch {
          failed.push(name);
        }
      }
      if (failed.length > 0) throw new Error(`cleanup failed for: ${failed.join(', ')}`);
    },
  };
}

/** Polls until `read` returns something other than undefined, or throws after `timeoutMs`. */
export async function waitFor<T>(
  read: () => Promise<T | undefined>,
  what: string,
  timeoutMs = 45_000,
): Promise<T> {
  if (process.env['KIT_IT_FORCE_FAILURE'] === 'during') {
    await new Promise((resolve) => setTimeout(resolve, 2_000)); // let the objects be made
    throw new Error(`failure forced while waiting for ${what}`);
  }
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

type Handle = (request: WebhookRequest) => Promise<WebhookResponse>;

/**
 * Models Stripe's retry of a delivery that was answered with a server error: the first answer goes back at once, and the same request
 * (same raw body and signature header) is delivered again after `delayMs`, up to `times` more times, until the handler answers below 500.
 * The Stripe CLI forwarder does not retry, so this stands in for the retry a real endpoint gets. `cancel` stops pending retries.
 */
export function withRedelivery(
  handle: Handle,
  { times, delayMs }: { times: number; delayMs: number },
): { handle: Handle; cancel: () => void; deliveries: () => number } {
  const timers = new Set<NodeJS.Timeout>();
  let count = 0;
  const attempt = async (request: WebhookRequest, left: number): Promise<WebhookResponse> => {
    count += 1;
    const response = await handle(request).catch(() => ({
      status: 500,
      body: { error: 'processing_failed' },
    }));
    if (response.status >= 500 && left > 0) {
      const timer = setTimeout(() => {
        timers.delete(timer);
        void attempt(request, left - 1);
      }, delayMs);
      timers.add(timer);
    }
    return response;
  };
  return {
    handle: (request) => attempt(request, times),
    cancel: () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    },
    deliveries: () => count,
  };
}

/**
 * A request as the handler reads it, whose signature headers and event body no failing assertion can print: they are not enumerable, so the
 * test runner's output of the object does not show them.
 */
export function unprintable(
  method: string,
  headers: WebhookRequest['headers'],
  rawBody: Buffer,
): WebhookRequest {
  return Object.defineProperties({ method } as WebhookRequest, {
    headers: { value: headers, enumerable: false },
    rawBody: { value: rawBody, enumerable: false },
  });
}

/** A local HTTP server that passes each POST to the kit's webhook handler with the raw body, as a deployed function would. */
export async function startWebhookServer(
  handle: (request: WebhookRequest) => Promise<WebhookResponse>,
): Promise<{ url: string; stop: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      handle(unprintable(req.method ?? 'POST', req.headers, Buffer.concat(chunks))).then(
        (response) => {
          res.writeHead(response.status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(response.body));
        },
        () => {
          res.writeHead(500).end();
        },
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('no port');
  return {
    url: `http://127.0.0.1:${String(address.port)}/webhook`,
    stop: () =>
      new Promise((resolve) => {
        server.close(() => {
          resolve();
        });
      }),
  };
}

/** The Stripe CLI environment: the key travels in the child's environment only, never on a command line. */
const cliEnv = (key: string) => ({
  ...process.env,
  STRIPE_API_KEY: key,
  STRIPE_CLI_TELEMETRY_OPTOUT: '1',
});

/**
 * Starts `stripe listen --forward-to <url>` and returns the signing secret it uses (from `--print-secret`, held in memory only). Nothing the
 * CLI prints is kept or shown. `stop` ends the listener.
 */
export async function startForwarding(
  key: string,
  url: string,
  events: readonly string[],
): Promise<{ secret: string; stop: () => void }> {
  // A failed command's own error text can hold its output, so it is replaced by a fixed message.
  const stdout = await run('stripe', ['listen', '--print-secret'], { env: cliEnv(key) }).then(
    (done) => done.stdout,
    () => {
      throw new Error('stripe listen --print-secret failed');
    },
  );
  const secret = stdout.trim();
  if (!/^whsec_[A-Za-z0-9_+/=-]{8,200}$/.test(secret)) throw new Error('no signing secret');
  const child = spawn('stripe', ['listen', '--forward-to', url, '--events', events.join(',')], {
    env: cliEnv(key),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('the Stripe CLI did not become ready'));
    }, 30_000);
    const onData = (chunk: Buffer) => {
      if (chunk.toString('utf8').includes('Ready!')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('exit', () => {
      reject(new Error('the Stripe CLI stopped'));
    });
  });
  return { secret, stop: () => child.kill('SIGTERM') };
}

/** Lists customers that carry the tag key (any run), all pages. */
export async function taggedCustomers(stripe: Stripe): Promise<Stripe.Customer[]> {
  const all = await stripe.customers.list({ limit: 100 }).autoPagingToArray({ limit: 10_000 });
  return all.filter((c) => c.metadata[TAG_KEY] !== undefined);
}

/** The ids of tagged customers older than an hour, leftovers of interrupted runs. They are another run's, so they are only listed. */
export async function oldCustomers(stripe: Stripe): Promise<string[]> {
  const nowS = Math.floor(Date.now() / 1000);
  return (await taggedCustomers(stripe))
    .filter((customer) => isLeftover(customer, nowS))
    .map((customer) => customer.id);
}

/** The ids of test clocks that a run named with its tag and left behind for more than an hour; listed only. */
export async function oldClocks(stripe: Stripe): Promise<string[]> {
  const nowS = Math.floor(Date.now() / 1000);
  const clocks = await stripe.testHelpers.testClocks
    .list({ limit: 100 })
    .autoPagingToArray({ limit: 10_000 });
  return clocks
    .filter((clock) => TAG_VALUE.test(clock.name ?? '') && nowS - clock.created > LEFTOVER_AGE_S)
    .map((clock) => clock.id);
}

/** Lists test clocks that a run named with its tag (any run), all pages. */
export async function taggedClocks(stripe: Stripe): Promise<Stripe.TestHelpers.TestClock[]> {
  const all = await stripe.testHelpers.testClocks
    .list({ limit: 100 })
    .autoPagingToArray({ limit: 10_000 });
  return all.filter((clock) => TAG_VALUE.test(clock.name ?? ''));
}

/** The webhook server and the Stripe CLI forwarder for one test file, with the handler set when `handlers` is called. */
export async function startFlow(
  key: string,
  events: readonly string[],
  options: { redeliver?: { times: number; delayMs: number } } = {},
): Promise<{
  useHandler: (handler: Parameters<typeof startWebhookServer>[0]) => void;
  secret: string;
  stop: () => Promise<void>;
}> {
  let handle: Parameters<typeof startWebhookServer>[0] = () =>
    Promise.resolve({ status: 503, body: { error: 'not_ready' } });
  const server = await startWebhookServer((request) => handle(request));
  let forwarding: Awaited<ReturnType<typeof startForwarding>>;
  try {
    forwarding = await startForwarding(key, server.url, events);
  } catch (error) {
    await server.stop();
    throw error;
  }
  let cancel = (): void => undefined;
  return {
    useHandler: (handler) => {
      cancel();
      if (options.redeliver === undefined) {
        handle = handler;
        return;
      }
      const retrying = withRedelivery(handler, options.redeliver);
      handle = retrying.handle;
      cancel = retrying.cancel;
    },
    secret: forwarding.secret,
    stop: async () => {
      cancel();
      forwarding.stop();
      await server.stop();
    },
  };
}

/** What a run left in the account: its own objects (a failure of the run's clean-up) and the number of tagged objects that belong to other runs. */
export interface RunLeftovers {
  readonly customers: readonly string[];
  readonly clocks: readonly string[];
  /** Tagged customers and test clocks of other runs: reported, never a failure here; the sweep removes them once they are over an hour old. */
  readonly foreign: number;
}

/** Splits the tagged customers and test clocks into those of the run with this id and the number that belong to other runs. */
export async function runLeftovers(stripe: Stripe, id: string): Promise<RunLeftovers> {
  const customers = await taggedCustomers(stripe);
  const clocks = await taggedClocks(stripe);
  const own = customers.filter((c) => isOfRun(c.metadata[TAG_KEY], id));
  const ownClocks = clocks.filter((c) => isOfRun(c.name, id));
  return {
    customers: own.map((c) => c.id),
    clocks: ownClocks.map((c) => c.id),
    foreign: customers.length - own.length + (clocks.length - ownClocks.length),
  };
}

/**
 * The objects the CLI's fixture of an event creates, as `--add` parameters that put the run's tag on each. A payment intent that the fixture's
 * session makes gets it through the session, and its charge takes the intent's. The session is told to make no customer. An event without an entry here is refused, so that no new
 * trigger can make untagged objects. Events cannot be tagged.
 */
export function fixtureMarks(event: string, tag: string): string[] {
  const objects: Readonly<Record<string, readonly string[]>> = {
    'checkout.session.completed': ['product', 'price', 'checkout_session', 'payment_method'],
  };
  const made = objects[event];
  if (made === undefined) throw new Error(`stripe trigger ${event} has no tags and failed`);
  if (!TAG_VALUE.test(tag)) throw new TypeError('not a run tag');
  return [
    ...made.map((name) => `${name}:metadata[${TAG_KEY}]=${tag}`),
    `checkout_session:payment_intent_data[metadata][${TAG_KEY}]=${tag}`,
    // the session would otherwise make a customer of its own, which no parameter can tag
    'checkout_session:customer_creation=if_required',
  ];
}

/**
 * Runs `stripe trigger <event>` against the test account with the key in the child environment only; `adds` are `--add` parameters
 * (for example `checkout_session:metadata[firebaseUid]=...`). Nothing the CLI prints is returned or shown; a failure carries a fixed message.
 */
export async function triggerEvent(
  key: string,
  event: string,
  adds: readonly string[],
  tag: string,
): Promise<void> {
  const marked = [...fixtureMarks(event, tag), ...adds];
  const args = ['trigger', event, ...marked.flatMap((add) => ['--add', add])];
  await run('stripe', args, { env: cliEnv(key) }).then(
    () => undefined,
    () => {
      throw new Error(`stripe trigger ${event} failed`);
    },
  );
}

/**
 * Finds the newest Checkout session that matches `wanted`, reading as many pages as needed (newest first) up to `max` sessions, so a busy test account
 * does not hide it behind more than one page of other sessions. When the maximum is reached with no match it throws, so a clean-up that
 * depends on the session is never skipped quietly; `undefined` means the whole list was read and nothing matched.
 */
export async function findSession(
  stripe: Stripe,
  wanted: (session: Stripe.Checkout.Session) => boolean,
  max = 2_000,
): Promise<Stripe.Checkout.Session | undefined> {
  let seen = 0;
  for await (const session of stripe.checkout.sessions.list({ limit: 100 })) {
    if (wanted(session)) return session;
    seen += 1;
    if (seen >= max)
      throw new Error(
        `no matching Checkout session among the newest ${String(max)}: its objects could not be cleaned up`,
      );
  }
  return undefined;
}
