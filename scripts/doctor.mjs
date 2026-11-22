#!/usr/bin/env node
// `npm run doctor`: checks that a project is set up to run the kit, and says the next step for the first thing that is wrong.
// One line per check: `ok <check> <what was found>`, `FAIL <check> <what is wrong>. Next: <one plain step>` or `skip <check> <why>`.
// It exits 1 when any check fails. It reads environment variable NAMES and tests the SHAPE of a value (a test-mode key, a signing secret)
// but never prints, logs or stores a value: not the value, not a path taken from a variable, not an error message that might hold one.
// The quickstart check runs the built webhook handler on 127.0.0.1 with a signing secret made here, so it needs no key and no network.
// Test mode only. Written from Node's public APIs.
import { existsSync, readFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { join } from 'node:path';
import { javaEnv } from './test-emulator.mjs';

export const NODE_MIN = 20;
const KEY_NAME = 'STRIPE_TEST_SECRET_KEY';
const SECRET_NAMES = ['STRIPE_WEBHOOK_SECRET', 'SMOKE_WEBHOOK_SECRET'];
const SECRET_SHAPE = /^whsec_[A-Za-z0-9_+/=-]{8,200}$/;
const TEST_KEY_SHAPE = /^(sk|rk)_test_[A-Za-z0-9]{8,}$/;
const LIVE_KEY_SHAPE = /^(sk|rk)_live_/;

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
      `${KEY_NAME} holds a live-mode key, which this kit refuses`,
      'Use a test-mode key: switch the Stripe Dashboard to test mode and copy its secret key',
    );
  }
  if (!TEST_KEY_SHAPE.test(value)) {
    return fail(
      `${KEY_NAME} does not look like a test-mode secret key`,
      'Copy the secret key from the Stripe Dashboard in test mode, with no spaces around it',
    );
  }
  return pass(`${KEY_NAME} is set (a test-mode key)`);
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
