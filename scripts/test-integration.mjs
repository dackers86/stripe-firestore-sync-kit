// Runs the integration tests (test/integration): the Firestore emulator plus the real Stripe TEST-mode API, with the Stripe CLI forwarding
// events to a local webhook server. Not part of `npm run ci`. The key is read from the environment variable STRIPE_TEST_SECRET_KEY by the
// test process only: it is never printed, never put on a command line and never written to a file. A live or restricted key is refused
// here before any request (exit 2). A missing key, Stripe CLI or Java runtime skips the run with a plain message (exit 0).
import { spawn, spawnSync } from 'node:child_process';
import { openSync } from 'node:fs';
import { connect } from 'node:net';
import { setTimeout } from 'node:timers';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, freePorts, writePortedConfig } from './emulator-lock.mjs';
import { isMain } from './is-main.mjs';
import { runRedacted } from './redact-output.mjs';
import { javaEnv } from './test-emulator.mjs';

const PROJECT = 'demo-stripe-kit-integration';
const EMULATOR_HOST = '127.0.0.1';

/** A copy of the environment with the id of this run, six hex characters: every test file tags what it creates with it, so the clean-up check can tell this run's objects from another run's. */
export function withRunId(env, id = randomBytes(3).toString('hex')) {
  return { ...env, KIT_IT_RUN_ID: id };
}

/** The environment for the emulators: the run id (the functions fixture names its customer collection with it) and no Stripe key. */
export function emulatorEnv(env, id) {
  return withRunId(withoutKey(env), id);
}

/** A copy of the environment without the Stripe key and without any other name that starts with `STRIPE_` (an API key can sit under another name). */
export function withoutKey(env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('STRIPE_')));
}

function waitForPort(host, port, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const socket = connect({ host, port }, () => {
        socket.end();
        resolve(true);
      });
      socket.on('error', () => {
        socket.destroy();
        if (Date.now() > deadline) resolve(false);
        else setTimeout(attempt, 500);
      });
    };
    attempt();
  });
}

const TEST_SECRET_KEY = /^sk_test_[A-Za-z0-9]{8,200}$/;

/** -> { run: true } or { run: false, exitCode, messages }. No message ever contains the key. */
export function checkPrerequisites({ env, stripeCli, java }) {
  const key = env['STRIPE_TEST_SECRET_KEY'];
  if (key !== undefined && key !== '' && !TEST_SECRET_KEY.test(key)) {
    return {
      run: false,
      exitCode: 2,
      messages: [
        'STRIPE_TEST_SECRET_KEY is not a test-mode secret key (sk_test_...); nothing was run.',
      ],
    };
  }
  const messages = [];
  if (key === undefined || key === '') {
    messages.push('STRIPE_TEST_SECRET_KEY is not set: set it to a Stripe test-mode secret key.');
  }
  if (!stripeCli)
    messages.push(
      'The Stripe CLI is not installed: install it from https://docs.stripe.com/stripe-cli.',
    );
  if (!java)
    messages.push(
      'Java is not available: set JAVA_HOME to a JDK 21 folder (the Firestore emulator needs it).',
    );
  return messages.length === 0 ? { run: true } : { run: false, exitCode: 0, messages };
}

async function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const env = javaEnv(process.env);
  const id = randomBytes(3).toString('hex'); // one id for the emulators and every test file of this run
  const stripeCli = spawnSync('stripe', ['--version'], { stdio: 'ignore' }).status === 0;
  const verdict = checkPrerequisites({ env: process.env, stripeCli, java: env !== null });
  if (!verdict.run) {
    for (const message of verdict.messages) console.error(`test:integration skipped: ${message}`);
    return verdict.exitCode;
  }
  // The functions codebase in test/functions-fixture loads the built package (dist), so it is built here: a fresh checkout has none, and an old one would
  // test old code.
  const build = spawnSync('npm', ['run', 'build', '--silent'], {
    cwd: root,
    env: withoutKey(env),
    stdio: 'inherit',
  });
  if (build.status !== 0) {
    console.error(
      'test:integration: the build failed, so the functions fixture cannot load the package.',
    );
    return 1;
  }
  // The run takes the repository's emulator lock and free ports (see scripts/emulator-lock.mjs): two runs started together do not collide.
  const release = await acquireLock({
    onWait: () => console.error('test:integration: another emulator run holds the lock; waiting'),
  });
  const [EMULATOR_PORT, AUTH_PORT, FUNCTIONS_PORT] = await freePorts(3);
  const config = writePortedConfig(root, {
    firestore: EMULATOR_PORT,
    auth: AUTH_PORT,
    functions: FUNCTIONS_PORT,
  });
  const firebase = join(root, 'node_modules', '.bin', 'firebase');
  // KIT_IT_EMULATOR_LOG=<file> keeps the emulators' own output there (it is otherwise discarded); the key is not in the emulators' environment.
  const emulatorLog = process.env['KIT_IT_EMULATOR_LOG'];
  const emulatorOut = emulatorLog ? openSync(emulatorLog, 'w') : 'ignore';
  // The emulator process never gets the key: it is started with an environment without it, and only the test process has it.
  const emulator = spawn(
    firebase,
    [
      'emulators:start',
      '--config',
      config.file,
      '--only',
      'firestore,auth,functions',
      '--project',
      PROJECT,
      '--non-interactive',
    ],
    {
      cwd: root,
      env: emulatorEnv(env, id),
      stdio: ['ignore', emulatorOut, emulatorOut],
      detached: true,
    },
  );
  const stop = () => {
    try {
      process.kill(-emulator.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  };
  try {
    for (const [name, port] of [
      ['Firestore', EMULATOR_PORT],
      ['Auth', AUTH_PORT],
      ['Functions', FUNCTIONS_PORT],
    ]) {
      if (!(await waitForPort(EMULATOR_HOST, port, 90_000))) {
        console.error(`test:integration: the ${name} emulator did not start in 90 seconds.`);
        return 1;
      }
    }
    // The tests' output passes through the redaction: a failing test prints Stripe's errors, which hold a masked form of the key.
    return await runRedacted(
      join(root, 'node_modules', '.bin', 'vitest'),
      ['run', '--config', 'vitest.integration.config.ts'],
      {
        cwd: root,
        env: {
          ...withRunId(env, id),
          KIT_IT_FILTERED: '1', // the tests refuse a key without it
          NO_COLOR: '1', // colour codes inside a value would hide it from the redaction
          FORCE_COLOR: '0',
          STRIPE_CLI_TELEMETRY_OPTOUT: '1',
          FIRESTORE_EMULATOR_HOST: `${EMULATOR_HOST}:${String(EMULATOR_PORT)}`,
          FIREBASE_AUTH_EMULATOR_HOST: `${EMULATOR_HOST}:${String(AUTH_PORT)}`,
          KIT_IT_FUNCTIONS_URL: `http://${EMULATOR_HOST}:${String(FUNCTIONS_PORT)}`,
          GCLOUD_PROJECT: PROJECT,
        },
      },
      { secrets: [process.env['STRIPE_TEST_SECRET_KEY']] },
    );
  } finally {
    stop();
    config.remove();
    release();
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await main();
}
