import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { endTree, onStop, processTree, removeDebugLogs, runQuiet } from '../scripts/run-quiet.mjs';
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

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (done) => {
  for (let i = 0; i < 400 && !done(); i += 1) await new Promise((next) => setTimeout(next, 25));
  return done();
};

describe('the processes of the tests', () => {
  it('are the process and everything under it, and no other', () => {
    const table = () => '  1     0\n 10     1\n 11    10\n 12    11\n 13    10\n 20     1\n';
    expect(processTree(10, table).sort()).toEqual([10, 11, 12, 13]);
    expect(
      processTree(10, () => {
        throw new Error('no ps');
      }),
    ).toEqual([10]);
  });

  it('end all together, also one that ignores the request, started by a child of the first', async () => {
    const stubborn =
      "process.on('SIGTERM',()=>{});console.log(process.pid);setInterval(()=>{},1000)";
    const first = spawn(
      process.execPath,
      [
        '-e',
        `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(stubborn)}],{stdio:'inherit'});setInterval(()=>{},1000)`,
      ],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    let out = '';
    first.stdout.on('data', (chunk) => (out += chunk));
    expect(await until(() => out.includes('\n'))).toBe(true);
    const second = Number(out);
    const finish = endTree(first.pid);
    expect(await until(() => !alive(first.pid) || first.signalCode !== null)).toBe(true);
    finish();
    expect(await until(() => !alive(second))).toBe(true);
  });

  it('are never this process, process 1 or a missing id', () => {
    const sent = [];
    for (const pid of [undefined, 0, 1, -5, process.pid])
      endTree(pid, { kill: (...args) => sent.push(args) })();
    expect(sent).toEqual([]);
  });
});

describe('a run that is asked to stop', () => {
  it('tidies once however often it is asked, and ends with a failure', () => {
    const done = [];
    const handlers = {};
    onStop(() => done.push('tidied'), {
      on: (signal, handler) => (handlers[signal] = handler),
      exit: (code) => done.push(code),
    });
    handlers.SIGINT();
    handlers.SIGINT();
    handlers.SIGTERM();
    expect(done).toEqual(['tidied', 1]);
  });

  it('tidies up first and ends with a failure', () => {
    const done = [];
    const handlers = {};
    onStop(() => done.push('tidied'), {
      on: (signal, handler) => (handlers[signal] = handler),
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
