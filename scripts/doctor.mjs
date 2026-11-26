#!/usr/bin/env node
// `npm run doctor`: checks that a project is set up to run the kit, and says the next step for the first thing that is wrong.
// One line per check: `ok <check> <what was found>`, `FAIL <check> <what is wrong>. Next: <one plain step>` or `skip <check> <why>`.
// It exits 1 when any check fails. It reads environment variable NAMES and tests the SHAPE of a value (a test-mode key, a signing secret)
// but never prints, logs or stores a value: not the value, not a path taken from a variable, not an error message that might hold one.
// The quickstart check runs the built webhook handler on 127.0.0.1 with a signing secret made here, so it needs no key and no network.
// It sends nothing to Stripe and changes nothing there, whatever the mode of the key. Written from Node's public APIs.
import { createHmac, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from './is-main.mjs';
import { startSmokeServer } from './smoke-server.mjs';
import { javaEnv } from './test-emulator.mjs';

export const NODE_MIN = 20;
const KEY_NAME = 'STRIPE_TEST_SECRET_KEY';
const SECRET_NAMES = ['STRIPE_WEBHOOK_SECRET', 'SMOKE_WEBHOOK_SECRET'];
const SECRET_SHAPE = /^whsec_[A-Za-z0-9_+/=-]{8,200}$/;
const TEST_KEY_SHAPE = /^sk_test_[A-Za-z0-9]{8,200}$/; // the shape the integration run accepts: a restricted key is refused there too
const RESTRICTED_TEST_KEY_SHAPE = /^rk_test_/;
const LIVE_KEY_SHAPE = /^(sk|rk)_live_/;
const USAGE = 'usage: node scripts/doctor.mjs [--no-integration] [--root <folder>]';
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const pass = (text) => ({ ok: true, text });
const fail = (text, step) => ({ ok: false, text, step });

export function checkNode(version) {
  const major = /^v(\d+)\./.exec(typeof version === 'string' ? version : '');
  if (major === null)
    return fail(
      'the Node version cannot be read',
      `Install Node.js ${String(NODE_MIN)} or later from https://nodejs.org and open a new terminal`,
    );
  if (Number(major[1]) < NODE_MIN) {
    return fail(
      `node ${version} is older than ${String(NODE_MIN)}`,
      `Install Node.js ${String(NODE_MIN)} or later from https://nodejs.org and open a new terminal`,
    );
  }
  return pass(`node ${version} (${String(NODE_MIN)} or later is needed)`);
}

export function checkTools(root, exists = existsSync) {
  return exists(join(root, 'node_modules', '.bin', 'firebase'))
    ? pass('the dependencies are installed (firebase-tools found)')
    : fail('the dependencies are not installed (firebase-tools is missing)', 'Run: npm ci');
}

export function checkBuild(root, exists = existsSync) {
  return exists(join(root, 'dist', 'index.js'))
    ? pass('the package is built (dist/index.js found)')
    : fail('the package is not built (dist/index.js is missing)', 'Run: npm run build');
}

export function checkJava(env, exists = existsSync) {
  return javaEnv(env, exists) === null
    ? fail(
        'no Java runtime was found for the Firestore emulator',
        'Set JAVA_HOME to a JDK 21 folder (for example the Homebrew openjdk@21 folder)',
      )
    : pass('a Java runtime was found for the Firestore emulator');
}

export function checkApiKey(env) {
  const value = env[KEY_NAME];
  if (typeof value !== 'string' || value.trim() === '') {
    return fail(
      `${KEY_NAME} is not set`,
      `Run: export ${KEY_NAME}=<your test-mode secret key> in your shell (not in a file), then run the doctor again`,
    );
  }
  if (LIVE_KEY_SHAPE.test(value.trim())) {
    return fail(
      `${KEY_NAME} holds a live-mode key; the repository's integration run takes a test-mode secret key only (nothing was sent to Stripe)`,
      'Use a test-mode key: switch the Stripe Dashboard to test mode and copy its secret key',
    );
  }
  if (RESTRICTED_TEST_KEY_SHAPE.test(value.trim())) {
    return fail(
      `${KEY_NAME} holds a restricted test-mode key; the repository's integration run takes a secret key (sk_test_) only`,
      'Copy the secret key from the Stripe Dashboard in test mode',
    );
  }
  if (!TEST_KEY_SHAPE.test(value)) {
    return fail(
      `${KEY_NAME} does not look like a test-mode secret key`,
      'Copy the secret key from the Stripe Dashboard in test mode, with no spaces around it',
    );
  }
  return pass(`${KEY_NAME} is set (a test-mode secret key)`);
}

export function checkWebhookSecret(env) {
  const name = SECRET_NAMES.find((n) => typeof env[n] === 'string' && env[n].trim() !== '');
  if (name === undefined) {
    return fail(
      `${SECRET_NAMES.join(' or ')} is not set`,
      'Run: export SMOKE_WEBHOOK_SECRET="$(stripe listen --print-secret)" in your shell (not in a file), then run the doctor again',
    );
  }
  if (!SECRET_SHAPE.test(env[name])) {
    return fail(
      `${name} does not hold a webhook signing secret`,
      'Set it to the signing secret that `stripe listen --print-secret` prints, with no spaces around it',
    );
  }
  return pass(`${name} is set (a signing secret)`);
}

/** Tries one TCP connection; resolves true when something accepts it within the time limit. */
export function tcpReachable(host, port, timeoutMs = 1500) {
  return new Promise((resolveReach) => {
    const socket = netConnect({ host, port });
    const done = (value) => {
      socket.destroy();
      resolveReach(value);
    };
    socket.setTimeout(timeoutMs, () => {
      done(false);
    });
    socket.once('connect', () => {
      done(true);
    });
    socket.once('error', () => {
      done(false);
    });
  });
}

export async function checkFirestoreHost(env, connect = tcpReachable) {
  const value = env['FIRESTORE_EMULATOR_HOST'];
  if (typeof value !== 'string' || value === '') {
    return pass(
      'FIRESTORE_EMULATOR_HOST is not set (npm run test:emulator starts its own emulator)',
    );
  }
  const m = /^([A-Za-z0-9.-]+):(\d{1,5})$/.exec(value);
  const port = m === null ? 0 : Number(m[2]);
  if (m === null || port < 1 || port > 65535) {
    return fail(
      'FIRESTORE_EMULATOR_HOST is not in the form host:port',
      'Set FIRESTORE_EMULATOR_HOST to host:port (for example 127.0.0.1:8187) or unset it',
    );
  }
  const reachable = await Promise.resolve()
    .then(() => connect(m[1], port))
    .catch(() => false);
  return reachable
    ? pass('the Firestore emulator answers')
    : fail(
        'nothing answers at FIRESTORE_EMULATOR_HOST',
        'Start the Firestore emulator (npm run test:emulator starts one for a test run) or unset FIRESTORE_EMULATOR_HOST',
      );
}

function readJson(read, path) {
  let text;
  try {
    text = read(path);
  } catch {
    return { missing: true };
  }
  try {
    return { value: JSON.parse(text) };
  } catch {
    return { invalid: true };
  }
}

export function checkConfig(root, readFile = (p) => readFileSync(p, 'utf8')) {
  const fb = readJson(readFile, join(root, 'firebase.json'));
  if (fb.missing === true)
    return fail(
      'firebase.json is missing',
      'Restore firebase.json from the repository (it names the Firestore emulator port)',
    );
  if (fb.invalid === true)
    return fail(
      'firebase.json is not valid JSON',
      'Fix firebase.json so that it is valid JSON, or restore it from the repository',
    );
  const port = fb.value?.emulators?.firestore?.port;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return fail(
      'firebase.json does not name a Firestore emulator port',
      'Set emulators.firestore.port in firebase.json to a port number (the repository uses 8187)',
    );
  }
  const pkg = readJson(readFile, join(root, 'package.json'));
  if (
    pkg.missing === true ||
    pkg.invalid === true ||
    pkg.value === null ||
    typeof pkg.value !== 'object'
  ) {
    return fail(
      'package.json is missing or not valid JSON',
      'Run the doctor from the repository folder, or restore package.json',
    );
  }
  return pass('firebase.json and package.json are valid and name a Firestore emulator port');
}

export async function checkQuickstart({
  factory,
  load,
  root = defaultRoot,
  start = startSmokeServer,
} = {}) {
  const loadBuild = load ?? (() => import(pathToFileURL(join(root, 'dist', 'index.js')).href));
  let pkg = factory;
  if (pkg === undefined) {
    try {
      pkg = await loadBuild();
    } catch {
      return fail('the built package cannot be loaded', 'Run: npm run build');
    }
  }
  if (
    typeof pkg?.createWebhookHandler !== 'function' ||
    typeof pkg.createMemoryEventStore !== 'function'
  ) {
    return fail('the built package does not export the webhook handler', 'Run: npm run build');
  }
  const secret = `whsec_${randomBytes(16).toString('hex')}`;
  let running;
  try {
    running = await start({ factory: pkg, secret, port: 0, out: () => undefined });
    const body = JSON.stringify({
      id: 'evt_doctor_0001',
      object: 'event',
      type: 'invoice.paid',
      livemode: false,
      data: { object: { id: 'in_doctor_1' } },
    });
    const t = String(Math.floor(Date.now() / 1000));
    const header = `t=${t},v1=${createHmac('sha256', secret).update(`${t}.`).update(body).digest('hex')}`;
    const send = async (text) =>
      (
        await globalThis.fetch(`http://127.0.0.1:${String(running.port)}/webhook`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'stripe-signature': header },
          body: text,
        })
      ).status;
    const good = await send(body);
    const tampered = await send(`${body} `);
    const codes = running.summary().byCode;
    if (good === 200 && tampered === 400 && codes['applied'] === 1 && codes['no_match'] === 1) {
      return pass(
        'a signed test event was answered 200 applied and a tampered one 400 no_match (the check used a signing secret made for it)',
      );
    }
    return fail(
      'the webhook server did not answer as the quickstart says',
      'Run: npm run build, then npm test, and report the failing test if it repeats',
    );
  } catch {
    return fail(
      'the webhook server could not be started or reached',
      'Run: npm run build, then run the doctor again',
    );
  } finally {
    if (running !== undefined) await running.close();
  }
}

/** Runs every check, prints one line each and returns the exit code (0 all fine, 1 a check failed, 2 a bad option). */
export async function runDoctor({
  env = process.env,
  version = process.version,
  root = defaultRoot,
  exists = existsSync,
  readFile = (p) => readFileSync(p, 'utf8'),
  connect = tcpReachable,
  factory,
  load,
  argv = [],
  out = console.log,
} = {}) {
  let dir = root;
  let integration = true;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--no-integration') integration = false;
    else if (
      argv[i] === '--root' &&
      typeof argv[i + 1] === 'string' &&
      argv[i + 1] !== '' &&
      !argv[i + 1].startsWith('--')
    ) {
      i += 1;
      dir = resolve(argv[i]);
    } else {
      out(USAGE);
      return 2;
    }
  }
  const counts = { ok: 0, failed: 0, skipped: 0 };
  const emit = (id, r) => {
    if (r.skip !== undefined) {
      counts.skipped += 1;
      out(`skip ${id} ${r.skip}`);
    } else if (r.ok) {
      counts.ok += 1;
      out(`ok ${id} ${r.text}`);
    } else {
      counts.failed += 1;
      out(`FAIL ${id} ${r.text}. Next: ${r.step}`);
    }
  };
  const guarded = async (id, fn) => {
    try {
      return await fn();
    } catch {
      return fail(`${id} could not be checked`, 'Run the doctor again; if it repeats, report it');
    }
  };
  const skip = (reason) => ({ skip: reason });
  const off = 'skipped by --no-integration';
  emit('node', await guarded('node', () => checkNode(version)));
  emit('tools', await guarded('tools', () => checkTools(dir, exists)));
  const build = await guarded('build', () => checkBuild(dir, exists));
  emit('build', build);
  emit('config', await guarded('config', () => checkConfig(dir, readFile)));
  emit('java', integration ? await guarded('java', () => checkJava(env, exists)) : skip(off));
  emit('api_key', integration ? await guarded('api_key', () => checkApiKey(env)) : skip(off));
  emit('webhook_secret', await guarded('webhook_secret', () => checkWebhookSecret(env)));
  emit(
    'firestore_host',
    integration
      ? await guarded('firestore_host', () => checkFirestoreHost(env, connect))
      : skip(off),
  );
  emit(
    'quickstart',
    build.ok
      ? await guarded('quickstart', () => checkQuickstart({ factory, load, root: dir }))
      : skip('the build is missing (run npm run build first)'),
  );
  out(
    `doctor: ${String(counts.ok)} ok, ${String(counts.failed)} failed, ${String(counts.skipped)} skipped`,
  );
  return counts.failed > 0 ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = await runDoctor({ argv: process.argv.slice(2) });
}
