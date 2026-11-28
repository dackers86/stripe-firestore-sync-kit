import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { onStop, removeDebugLogs, runQuiet } from '../scripts/run-quiet.mjs';
import { checkPrerequisites } from '../scripts/test-integration.mjs';

const dir = mkdtempSync(join(tmpdir(), 'run-quiet-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Runs a child script and gives everything the command would have printed. */
async function run(script) {
  let out = '';
  const code = await runQuiet(
    process.execPath,
    ['-e', script],
    { env: { ...process.env } },
    {
      out: (text) => (out += text),
      pollMs: 20,
    },
  );
  return { code, out };
}

describe('runQuiet', () => {
  it('prints nothing the child writes to its output streams, also a part of an event with no marker', async () => {
    const { code, out } = await run(`
      process.stdout.write('madeup-partial-body "amount": 1900\\n');
      console.log({ data: 'madeup-partial-body' });
      process.stderr.write('wh' + 'sec_madeupmadeup madeup-partial-body\\n');
      require('node:fs').writeSync(1, 'madeup-partial-body');
      require('node:child_process').spawnSync(process.execPath, ['-e', 'console.log("madeup-partial-body")'], { stdio: 'inherit' });
      require('node:fs').appendFileSync(process.env.KIT_IT_REPORT, ' Test Files  1 passed (1)\\n');
      process.exitCode = 3;`);
    expect(code).toBe(3);
    expect(out).toBe(' Test Files  1 passed (1)\n');
  });

  it('prints the report while the child runs, through the removal of secrets, and removes the report file', async () => {
    const { out } = await run(`
      const fs = require('node:fs');
      fs.appendFileSync(process.env.KIT_IT_REPORT, 'first\\n');
      setTimeout(() => {
        fs.appendFileSync(process.env.KIT_IT_REPORT, 'secret wh' + 'sec_madeupmadeup\\n' + process.env.KIT_IT_REPORT + '\\n');
      }, 80);`);
    const [first, second, path] = out.split('\n');
    expect([first, second]).toEqual(['first', 'secret [removed]']);
    expect(existsSync(path)).toBe(false);
  });

  it('says that there was no report, without the child’s own words, and answers 1 for a command that cannot start', async () => {
    const { code, out } = await run("console.log('madeup-partial-body'); process.exitCode = 1;");
    expect(code).toBe(1);
    expect(out).toContain('ended without a report');
    expect(out).not.toContain('madeup');
    let text = '';
    expect(await runQuiet('/no/such/command', [], {}, { out: (t) => (text += t) })).toBe(1);
  });
});

describe('the emulators’ debug logs', () => {
  it('removes the ones written since the run began, and no other file', () => {
    const since = Date.now() - 1_000;
    for (const name of ['firestore-debug.log', 'firebase-debug.log', 'ui-debug.log', 'notes.log'])
      writeFileSync(join(dir, name), 'x');
    writeFileSync(join(dir, 'pubsub-debug.log'), 'older');
    utimesSync(join(dir, 'pubsub-debug.log'), new Date(0), new Date(0));
    expect(removeDebugLogs(dir, since).sort()).toEqual([
      'firebase-debug.log',
      'firestore-debug.log',
      'ui-debug.log',
    ]);
    expect(existsSync(join(dir, 'notes.log'))).toBe(true);
    expect(existsSync(join(dir, 'pubsub-debug.log'))).toBe(true);
  });
});

describe('a run that is asked to stop', () => {
  it('tidies up first and ends with a failure', () => {
    const done = [];
    const handlers = {};
    onStop(() => done.push('tidied'), {
      once: (signal, handler) => (handlers[signal] = handler),
      exit: (code) => done.push(code),
    });
    expect(Object.keys(handlers)).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
    handlers.SIGTERM();
    expect(done).toEqual(['tidied', 1]);
  });
});

describe('a kept emulator log', () => {
  it('is refused before anything runs, with a plain reason, because it cannot be filtered', () => {
    const verdict = checkPrerequisites({
      env: { STRIPE_TEST_SECRET_KEY: `sk_test_${'a'.repeat(24)}`, KIT_IT_EMULATOR_LOG: 'x.log' },
      stripeCli: true,
      java: true,
    });
    expect(verdict).toMatchObject({ run: false, exitCode: 2 });
    expect(verdict.messages.join(' ')).toMatch(/KIT_IT_EMULATOR_LOG.*cannot be filtered/);
    expect(verdict.messages.join(' ')).not.toContain('sk_test_a');
  });
});
