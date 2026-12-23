// Runs the integration tests (test/integration): the Firestore emulator plus the real Stripe TEST-mode API, with the Stripe CLI forwarding
// events to a local webhook server. Not part of `npm run ci`. The key is read from the environment variable STRIPE_TEST_SECRET_KEY by the
// test process only: it is never printed, never put on a command line and never written to a file. A live or restricted key is refused
// here before any request (exit 2). A missing key, Stripe CLI or Java runtime skips the run with a plain message (exit 0).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { connect } from 'node:net';
import { setTimeout } from 'node:timers';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, freePorts, writePortedConfig } from './emulator-lock.mjs';
import { finishResult, RESULT_PATH, removeResult } from './integration-result.mjs';
import { isMain } from './is-main.mjs';
import { addProcess, closeRun, objectsMayExist, startRun, tidyRuns } from './run-records.mjs';
import { endTree, onStop, removeDebugLogs, runQuiet } from './run-quiet.mjs';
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
  if (env['KIT_IT_EMULATOR_LOG']) {
    return {
      run: false,
      exitCode: 2,
      messages: [
        'KIT_IT_EMULATOR_LOG is set: the emulators’ log is no longer kept, because it cannot be filtered. Unset it; nothing was run.',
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
      'Java is not available: set JAVA_HOME to a JDK 25 folder (the Firestore emulator needs it).',
    );
  return messages.length === 0 ? { run: true } : { run: false, exitCode: 0, messages };
}

const CLEANUP = 'npm run test:integration:cleanup';

/** The lines about earlier runs of this checkout that still need attention. */
export function runNotices({ pending, running, unreadable = [] }) {
  return [
    ...unreadable.map(
      (id) => `the record of run ${id} cannot be read: it is kept, and nothing is done for it.`,
    ),
    ...running.map(
      ({ id, pids }) =>
        `run ${id} still has processes (${pids.join(' ')}; a negative number is a process group): left alone. If it was killed, end them first.`,
    ),
    ...(pending.length > 0
      ? [
          `interrupted run(s) ${pending.join(' ')} can still have objects at Stripe: run \`${CLEANUP}\`.`,
        ]
      : []),
  ];
}

/** `--cleanup`: removes what ended, interrupted runs left. No emulator, build or Stripe CLI is needed. */
export async function cleanup(
  root,
  env,
  { tidy = tidyRuns, run = runQuiet, say = console.log } = {},
) {
  const verdict = checkPrerequisites({ env, stripeCli: true, java: true });
  const state = tidy(root); // the logs of ended runs go also without a key
  const { running, unreadable } = state;
  for (const line of runNotices({ pending: [], running, unreadable })) say(line);
  if (state.pending.length === 0) {
    say('no interrupted run of this checkout has anything to clean up.');
    return 0;
  }
  if (!verdict.run) {
    for (const line of [
      ...verdict.messages,
      ...runNotices({ pending: state.pending, running: [] }),
    ])
      say(line);
    return 2;
  }
  const code = await run(
    join(root, 'node_modules', '.bin', 'vitest'),
    ['run', '--config', 'vitest.cleanup.config.ts'],
    { cwd: root, env: { ...env, KIT_IT_FILTERED: '1' } },
    { secrets: [env['STRIPE_TEST_SECRET_KEY']] },
  );
  const { pending } = tidy(root);
  for (const line of runNotices({ pending, running: [] })) say(line);
  return pending.length > 0 ? 1 : code;
}

function headCommit(root) {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  } catch {
    return undefined;
  }
}

async function main(args) {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  if (args.length > 0) {
    if (args.length === 1 && args[0] === '--cleanup') return cleanup(root, process.env);
    console.error('usage: test-integration [--cleanup]');
    return 2;
  }
  const started = Date.now();
  const resultFile = join(root, RESULT_PATH);
  removeResult(resultFile);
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
  // Earlier runs that ended lose their logs here; their objects at Stripe are removed only by the clean-up command.
  for (const line of runNotices(tidyRuns(root))) console.error(`test:integration: ${line}`);
  // The emulators run in a folder of this run, so their logs are known to be this run's.
  const logs = startRun(root, id);
  const firebase = join(root, 'node_modules', '.bin', 'firebase');
  // The emulators' own output is discarded: it can hold what was sent to them, and nothing could be sure to filter it.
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
      cwd: logs,
      env: emulatorEnv(env, id),
      stdio: 'ignore',
      detached: true,
    },
  );
  if (emulator.pid !== undefined) addProcess(root, id, -emulator.pid);
  const stop = () => {
    try {
      process.kill(-emulator.pid, 'SIGTERM');
    } catch {
      // already gone
    }
  };
  let tests; // the process id of the tests while they run
  const pause = new Int32Array(new SharedArrayBuffer(4));
  let tidied = false;
  /** Stops the emulators, gives them a moment to end, and removes the logs they wrote in this run. */
  const tidy = () => {
    if (tidied) return;
    tidied = true;
    const finishTests = endTree(tests); // first, so that they make nothing more at Stripe
    stop();
    Atomics.wait(pause, 0, 0, 3_000);
    finishTests();
    for (const folder of [root, join(root, 'test', 'functions-fixture')])
      removeDebugLogs(folder, started);
    config.remove();
    release();
    if (!closeRun(root, id)) {
      console.error(`test:integration: ${runNotices({ pending: [id], running: [] })[0]}`);
    }
  };
  onStop(tidy);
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
    objectsMayExist(root, id);
    // The tests' own output is discarded: only the reporter's lines are printed (see run-quiet.mjs).
    const code = await runQuiet(
      join(root, 'node_modules', '.bin', 'vitest'),
      ['run', '--config', 'vitest.integration.config.ts'],
      {
        cwd: root,
        env: {
          ...withRunId(env, id),
          KIT_IT_FILTERED: '1', // the tests refuse a key without it
          KIT_IT_SUMMARY: resultFile,
          STRIPE_CLI_TELEMETRY_OPTOUT: '1',
          FIRESTORE_EMULATOR_HOST: `${EMULATOR_HOST}:${String(EMULATOR_PORT)}`,
          FIREBASE_AUTH_EMULATOR_HOST: `${EMULATOR_HOST}:${String(AUTH_PORT)}`,
          KIT_IT_FUNCTIONS_URL: `http://${EMULATOR_HOST}:${String(FUNCTIONS_PORT)}`,
          GCLOUD_PROJECT: PROJECT,
        },
      },
      {
        secrets: [process.env['STRIPE_TEST_SECRET_KEY']],
        onSpawn: (pid) => {
          tests = pid;
          addProcess(root, id, pid);
        },
      },
    );
    tests = undefined;
    finishResult(resultFile, {
      exitCode: code,
      commit: headCommit(root),
      date: new Date().toISOString(),
    });
    return code;
  } finally {
    tidy();
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
