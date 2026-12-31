// Adds the entries of `customerMetadata` to the customers that the kit's customer mapping holds. For an operator who turns the setting on for customers made
// before it. NOT part of `npm run ci`, not in a workflow, not in the published package. Build the library first: npm run build
//
//   STRIPE_API_KEY=... node scripts/tag-customers.mjs --project <project id> --metadata '{"app":"mine"}' [--write] [--allow-live]
//                                                     [--collection stripeCustomers] [--start-after <cursor>]
//
// Without `--write` it only reads. It walks the mapping, never Stripe's customer list, so a customer that is not mapped cannot be reached. It sends only the
// keys a customer lacks and never changes a value that is there. It prints counts only: no customer id, user id, email or error message.
// Exit codes: 0 done, 1 an error or a stop (run it again), 2 bad arguments.
import { createHash } from 'node:crypto';
import { isMain } from './is-main.mjs';

const USAGE =
  'usage: tag-customers.mjs --project <id> --metadata <json> [--write] [--allow-live] [--collection <name>] [--start-after <cursor>]  (key in STRIPE_API_KEY)';
const API_KEY = /^(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{8,200}$/;
const LIVE_KEY = /^(?:sk|rk)_live_/;
const VALUE_FLAGS = ['--project', '--metadata', '--collection', '--start-after'];
const SWITCHES = ['--write', '--allow-live'];
/** Answers that the next customer would get too, so the run stops at the first. */
const STOPS = {
  StripeRateLimitError: 'rate_limit',
  StripeAuthenticationError: 'key_refused',
  StripePermissionError: 'key_lacks_permission',
};

/** The same rules as the kit's `customerMetadata` setting (a test compares the two), and at least one entry. Throws a `TypeError`. */
export function wantedEntries(input) {
  const entries =
    typeof input === 'object' && input !== null && !Array.isArray(input)
      ? Object.entries(input)
      : [];
  const valid = ([key, value]) =>
    key !== 'firebaseUid' &&
    key.length >= 1 &&
    key.length <= 40 &&
    !/[[\]]/.test(key) &&
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 500;
  if (entries.length < 1 || entries.length > 49 || !entries.every(valid))
    throw new TypeError('not a customerMetadata value');
  return entries;
}

function isGone(error) {
  return (
    (error?.code ?? error?.raw?.code) === 'resource_missing' &&
    (error.statusCode === undefined || error.statusCode === 404)
  );
}

const idempotencyKey = (customerId, metadata) =>
  `tag-customer-${createHash('sha256')
    .update(JSON.stringify([customerId, Object.entries(metadata).sort()]))
    .digest('hex')}`;

/**
 * Walks `store.listMappings` and, with `write`, adds the missing entries to each mapped customer. -> the counts, and `stopped` (a code) with `next`
 * (the cursor of the last mapping that was finished) when an answer of Stripe, or a listing that fails part-way, ends the run early.
 */
export async function tagCustomers({ store, stripe, metadata, write = false, startAfter }) {
  const wanted = wantedEntries(metadata);
  const counts = { mapped: 0, tagged: 0, change: 0, changed: 0, gone: 0, differing: 0, errors: 0 };
  let next = startAfter;
  const mappings = store.listMappings(startAfter === undefined ? undefined : { startAfter });
  try {
    for await (const { customerId, cursor } of mappings) {
      try {
        const customer = await stripe.customers.retrieve(customerId).catch((error) => {
          if (isGone(error)) return undefined;
          throw error;
        });
        if (customer === undefined || customer.deleted === true) counts.gone += 1;
        else {
          const held = customer.metadata ?? {};
          const missing = Object.fromEntries(wanted.filter(([key]) => !Object.hasOwn(held, key)));
          const differs = wanted.some(
            ([key, value]) => Object.hasOwn(held, key) && held[key] !== value,
          );
          const lacks = Object.keys(missing).length > 0;
          if (differs) counts.differing += 1;
          if (lacks) counts.change += 1;
          else if (!differs) counts.tagged += 1;
          if (lacks && write) {
            await stripe.customers.update(
              customerId,
              { metadata: missing },
              { idempotencyKey: idempotencyKey(customerId, missing) },
            );
            counts.changed += 1;
          }
        }
      } catch (error) {
        const stopped = Object.hasOwn(STOPS, error?.type) ? STOPS[error.type] : undefined;
        if (stopped !== undefined) return { ...counts, stopped, next };
        counts.errors += 1;
      }
      counts.mapped += 1;
      next = cursor;
    }
  } catch (error) {
    // The listing itself failed. With nothing done yet there is nothing to report but the error.
    if (counts.mapped === 0) throw error;
    return { ...counts, stopped: 'mapping_failed', next };
  }
  return counts;
}

function parseArgs(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    if (SWITCHES.includes(flag)) options[flag] = true;
    else if (VALUE_FLAGS.includes(flag) && args[i + 1] !== undefined) {
      options[flag] = args[i + 1];
      i += 1;
    } else return undefined;
  }
  return options;
}

/** The real store and client. Firestore signs in with the application default credentials, or talks to the emulator when its variable is set. */
export async function connect({ key, project, collection }) {
  const [
    { default: Stripe },
    { initializeApp },
    { getFirestore },
    { createFirestoreCustomerStore },
  ] = await Promise.all([
    import('stripe'),
    import('firebase-admin/app'),
    import('firebase-admin/firestore'),
    import('../dist/index.js'),
  ]);
  const db = getFirestore(initializeApp({ projectId: project }));
  return {
    store: createFirestoreCustomerStore(db, collection === undefined ? {} : { collection }),
    // No retries: the run stops at the first rate limit answer and is started again by hand.
    stripe: new Stripe(key, { maxNetworkRetries: 0 }),
  };
}

export async function run({ args, env = process.env, out = console.log, open = connect }) {
  const options = parseArgs(args);
  if (options?.['--project'] === undefined || options['--metadata'] === undefined) {
    out(USAGE);
    return 2;
  }
  let metadata;
  try {
    metadata = JSON.parse(options['--metadata']);
    wantedEntries(metadata);
  } catch {
    out(
      'tag-customers: --metadata is not a customerMetadata value (a JSON object of 1 to 49 text entries)',
    );
    return 2;
  }
  const key = env.STRIPE_API_KEY;
  if (!API_KEY.test(key ?? '')) {
    out('tag-customers: set STRIPE_API_KEY to a secret or restricted key');
    return 2;
  }
  // A yes or no of its own: nothing taken from the key is ever printed.
  const live = LIVE_KEY.test(key);
  if (live && options['--allow-live'] !== true) {
    out('tag-customers: this is a live key; add --allow-live after a run in test mode');
    return 2;
  }
  const write = options['--write'] === true;
  let result;
  try {
    const { store, stripe } = await open({
      key,
      project: options['--project'],
      collection: options['--collection'],
    });
    result = await tagCustomers({
      store,
      stripe,
      metadata,
      write,
      startAfter: options['--start-after'],
    });
  } catch {
    out(
      'tag-customers: could not read the mapping; check npm run build, the project and your sign-in',
    );
    return 1;
  }
  out(
    `tag-customers: ${write ? 'write' : 'dry run, nothing changed'} (${live ? 'live' : 'test'} mode)`,
  );
  out(`mapped ${result.mapped}`);
  out(`already tagged ${result.tagged}`);
  out(`${write ? 'lacked entries' : 'would change'} ${result.change}`);
  if (write) out(`changed ${result.changed}`);
  out(`deleted or missing ${result.gone}`);
  out(`differing value ${result.differing}`);
  out(`errors ${result.errors}`);
  if (result.stopped !== undefined) {
    out(
      `stopped early: ${result.stopped}. Run again${result.next === undefined ? '' : ` with --start-after ${result.next}`}`,
    );
  }
  return result.errors > 0 || result.stopped !== undefined ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await run({ args: process.argv.slice(2) });
}
