// Runs the emulator tests (test/emulator) against the Firestore and Auth emulators that firebase-tools starts for the length of one command.
// It needs a Java runtime. The runtime is found for this one command only: JAVA_HOME if it is set, else the Homebrew openjdk@21 folder if it exists.
// Nothing is written to a shell file, no link is made and the PATH of the calling shell is not changed. The project id starts with "demo-",
// so the emulator uses a demo configuration and cannot reach a real Firebase project. Not part of `npm run ci`.
// The run takes the repository's emulator lock and free ports (see scripts/emulator-lock.mjs), so two runs started together do not collide.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, freePorts, writePortedConfig } from './emulator-lock.mjs';
import { isMain } from './is-main.mjs';

export const PROJECT = 'demo-stripe-kit';
export const FALLBACK_JAVA_HOME = '/opt/homebrew/opt/openjdk@21';

/** -> a message when the emulator's tools are not installed in this folder, or null. Run `npm ci` first. */
export function prerequisiteProblem(root, exists = existsSync) {
  if (exists(join(root, 'node_modules', '.bin', 'firebase'))) return null;
  return 'test:emulator: firebase is not installed in this folder; run npm ci first, then run this command again';
}

/** -> the environment for the child process, or null when no Java runtime can be found. */
export function javaEnv(env, exists = existsSync) {
  const home =
    env['JAVA_HOME'] ||
    (exists(join(FALLBACK_JAVA_HOME, 'bin', 'java')) ? FALLBACK_JAVA_HOME : undefined);
  if (!home) return null;
  return { ...env, JAVA_HOME: home, PATH: [join(home, 'bin'), env['PATH'] ?? ''].join(delimiter) };
}

/**
 * The arguments after `vitest` for the emulator run: no option runs every emulator test, as before; `--examples` runs the sample runs of the
 * examples only. Any other option is refused (null), so the command can run no other file.
 */
export function vitestArgs(argv) {
  if (argv.length === 0) return ['run', '--config', 'vitest.emulator.config.ts'];
  if (argv.length === 1 && argv[0] === '--examples') {
    return [
      'run',
      '--config',
      'vitest.emulator.config.ts',
      'test/emulator/samples-run.test.ts',
      '-t',
      'examples/',
    ];
  }
  return null;
}

async function main(argv = []) {
  const args = vitestArgs(argv);
  if (args === null) {
    console.error('usage: node scripts/test-emulator.mjs [--examples]');
    return 2;
  }
  const env = javaEnv(process.env);
  if (!env) {
    console.error(
      'test:emulator needs a Java runtime: set JAVA_HOME to a JDK 21 folder (for example the Homebrew openjdk@21 folder).',
    );
    return 2;
  }
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const problem = prerequisiteProblem(root);
  if (problem !== null) {
    console.error(problem);
    return 2;
  }
  const release = await acquireLock({
    onWait: () => console.error('test:emulator: another emulator run holds the lock; waiting'),
  });
  let config;
  try {
    const [firestore, auth] = await freePorts(2);
    config = writePortedConfig(root, { firestore, auth });
    return await new Promise((done) => {
      spawn(
        join(root, 'node_modules', '.bin', 'firebase'),
        [
          'emulators:exec',
          '--config',
          config.file,
          '--only',
          'firestore,auth',
          '--project',
          PROJECT,
          '--non-interactive',
          ['vitest', ...vitestArgs(argv)].join(' '),
        ],
        { cwd: root, env, stdio: 'inherit' },
      )
        .on('error', () => {
          console.error(
            'test:emulator: could not start firebase; run npm ci first, then run this command again',
          );
          done(2);
        })
        .on('exit', (code) => done(code ?? 1));
    });
  } finally {
    config?.remove();
    release();
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
