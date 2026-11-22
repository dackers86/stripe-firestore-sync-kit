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
