// Runs the integration tests (test/integration): the Firestore emulator plus the real Stripe TEST-mode API, with the Stripe CLI forwarding
// events to a local webhook server. Not part of `npm run ci`. The key is read from the environment variable STRIPE_TEST_SECRET_KEY by the
// test process only: it is never printed, never put on a command line and never written to a file. A live or restricted key is refused
// here before any request (exit 2). A missing key, Stripe CLI or Java runtime skips the run with a plain message (exit 0).
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { javaEnv } from './test-emulator.mjs';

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

function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const env = javaEnv(process.env);
  const stripeCli = spawnSync('stripe', ['--version'], { stdio: 'ignore' }).status === 0;
  const verdict = checkPrerequisites({ env: process.env, stripeCli, java: env !== null });
  if (!verdict.run) {
    for (const message of verdict.messages) console.error(`test:integration skipped: ${message}`);
    return verdict.exitCode;
  }
  const result = spawnSync(
    join(root, 'node_modules', '.bin', 'firebase'),
    [
      'emulators:exec',
      '--only',
      'firestore',
      '--project',
      'demo-stripe-kit-integration',
      '--non-interactive',
      'vitest run --config vitest.integration.config.ts',
    ],
    { cwd: root, env: { ...env, STRIPE_CLI_TELEMETRY_OPTOUT: '1' }, stdio: 'inherit' },
  );
  return result.status ?? 1;
}

if (isMain(import.meta.url)) {
  process.exitCode = main();
}
