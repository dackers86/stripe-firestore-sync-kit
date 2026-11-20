// Prints, or checks, the Firestore time-to-live policy for the event records. NOT part of `npm run ci`, not in a workflow, not in the published package.
// The kit writes `expiresAt` on every event record (a date). A time-to-live policy on that field is what makes Firestore delete expired records.
//
//   node scripts/ttl-policy.mjs command --project <project id> [--collection stripeEvents] [--database "(default)"]
//   node scripts/ttl-policy.mjs check   --project <project id> [--collection stripeEvents] [--database "(default)"]
//
// `command` prints the gcloud command that creates the policy; it runs nothing. `check` runs one read-only call, `gcloud firestore fields ttls list`,
// with your own gcloud sign-in, and prints one fixed line. Exit codes: 0 the policy is active, 1 it is missing, not active or could not be read, 2 bad arguments.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const FIELD = 'expiresAt';
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const DATABASE = /^(\(default\)|[a-z][a-z0-9-]{0,62})$/;
const STATE = /^[A-Z_]{1,30}$/;

function checked({ collection, database, project }) {
  if (typeof collection !== 'string' || !NAME.test(collection))
    throw new TypeError('collection is not a collection name');
  if (typeof database !== 'string' || !DATABASE.test(database))
    throw new TypeError('database is not a database id');
  if (typeof project !== 'string' || !NAME.test(project))
    throw new TypeError('project is not a project id');
}

/** -> the gcloud command line that creates the policy on `expiresAt` for the collection. */
export function ttlCommand(options) {
  checked(options);
  const { collection, database, project } = options;
  const db = database === '(default)' ? "'(default)'" : database;
  return `gcloud firestore fields ttls update ${FIELD} --collection-group=${collection} --enable-ttl --database=${db} --project=${project}`;
}

/**
 * Reads the list that `gcloud firestore fields ttls list --format=json` prints (one object per field, the Firestore field resource, with a `ttlConfig`
 * and its `state` when a policy exists) -> 'active', a lower case state such as 'creating' or 'needs_repair', 'unknown_state', 'missing' or 'unreadable'.
 */
export function ttlStatus(fields, collection) {
  if (!Array.isArray(fields) || fields.some((f) => typeof f !== 'object' || f === null))
    return 'unreadable';
  const wanted = `/collectionGroups/${collection}/fields/${FIELD}`;
  const found = fields.find(
    (f) =>
      typeof f.name === 'string' &&
      f.name.endsWith(wanted) &&
      typeof f.ttlConfig === 'object' &&
      f.ttlConfig !== null,
  );
  if (found === undefined) return 'missing';
  const state = found.ttlConfig.state;
  return typeof state === 'string' && STATE.test(state) ? state.toLowerCase() : 'unknown_state';
}

function parseArgs(args) {
  const value = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : undefined;
  };
  return {
    action: args[0],
    collection: value('--collection') ?? 'stripeEvents',
    database: value('--database') ?? '(default)',
    project: value('--project'),
  };
}

/** Runs a command and returns what it printed; the child's own error output is ignored, because gcloud can print the project there. */
export const defaultExec = (cmd, args) =>
  execFileSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
  });

export async function run({ args, exec = defaultExec, out = console.log }) {
  const options = parseArgs(args);
  if (options.action !== 'command' && options.action !== 'check') {
    out(
      'usage: ttl-policy.mjs command|check --project <id> [--collection <name>] [--database <id>]',
    );
    return 2;
  }
  try {
    checked(options);
  } catch {
    out('ttl: the project, collection or database is missing or not a plain name');
    return 2;
  }
  if (options.action === 'command') {
    out(ttlCommand(options));
    return 0;
  }
  let status;
  try {
    const listing = exec('gcloud', [
      'firestore',
      'fields',
      'ttls',
      'list',
      `--collection-group=${options.collection}`,
      `--database=${options.database}`,
      `--project=${options.project}`,
      '--format=json',
    ]);
    status = ttlStatus(JSON.parse(listing), options.collection);
  } catch (error) {
    if (error !== null && typeof error === 'object' && error.code === 'ENOENT') {
      out('ttl: gcloud is not installed or not on PATH');
      return 1;
    }
    status = 'unreadable';
  }
  if (status === 'unreadable') {
    out('ttl: could not read the policies');
    return 1;
  }
  out(`ttl: ${FIELD} policy on ${options.collection}: ${status}`);
  return status === 'active' ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await run({ args: process.argv.slice(2) });
}
