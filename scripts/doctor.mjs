#!/usr/bin/env node
// `npm run doctor`: checks that a project is set up to run the kit, and says the next step for the first thing that is wrong.
// One line per check: `ok <check> <what was found>`, `FAIL <check> <what is wrong>. Next: <one plain step>` or `skip <check> <why>`.
// It exits 1 when any check fails. It reads environment variable NAMES and tests the SHAPE of a value (a test-mode key, a signing secret)
// but never prints, logs or stores a value: not the value, not a path taken from a variable, not an error message that might hold one.
// The quickstart check runs the built webhook handler on 127.0.0.1 with a signing secret made here, so it needs no key and no network.
// Test mode only. Written from Node's public APIs.
import { existsSync } from 'node:fs';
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
