import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  acquireLock,
  freePorts,
  lockPath,
  LOCK_NAME,
  lockIsAbandoned,
  portedConfig,
  processAlive,
  processStart,
  writePortedConfig,
} from '../scripts/emulator-lock.mjs';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const folders = [];
const scratch = () => {
  const folder = mkdtempSync(join(tmpdir(), 'lock-test-'));
  folders.push(folder);
  return folder;
};
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

describe('the lock', () => {
  it('is a folder with the owner process id, released on request, and a second release does nothing', async () => {
    const dir = join(scratch(), LOCK_NAME);
    const release = await acquireLock({ dir, pid: 4242 });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('4242');
    release();
    expect(existsSync(dir)).toBe(false);
    const again = await acquireLock({ dir, pid: 4343 });
    release(); // an old release must not remove a lock that another owner now holds
    expect(existsSync(dir)).toBe(true);
    again();
    expect(existsSync(dir)).toBe(false);
  });

  it('waits while a live run holds it, says so once, and takes it when it is released', async () => {
    const dir = join(scratch(), LOCK_NAME);
    const first = await acquireLock({ dir, pid: 1001, alive: () => true });
    let said = 0;
    let polls = 0;
    const second = acquireLock({
      dir,
      pid: 1002,
      alive: () => true,
      pollMs: 1,
      onWait: () => (said += 1),
      sleep: async () => {
        polls += 1;
        if (polls === 3) first();
      },
    });
    const release = await second;
    expect(said).toBe(1);
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('1002');
    release();
  });

  it('gives up after the wait limit and leaves the holder alone', async () => {
    const dir = join(scratch(), LOCK_NAME);
    const first = await acquireLock({ dir, pid: 1001, alive: () => true });
    let clock = 0;
    await expect(
      acquireLock({
        dir,
        pid: 1002,
        alive: () => true,
        waitMs: 100,
        now: () => (clock += 60),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(/still held/);
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('1001');
    first();
  });

  it('is taken over from a run that crashed (its process is gone), and not from a live one', async () => {
    const dir = join(scratch(), LOCK_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), '777'); // a crashed run left this behind
    const release = await acquireLock({ dir, pid: 888, alive: (pid) => pid !== 777 });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('888');
    release();
  });

  it('is taken over from a folder that never got its process id file once it is old, and not before', async () => {
    const dir = join(scratch(), LOCK_NAME);
    mkdirSync(dir);
    let polls = 0;
    const release = await acquireLock({
      dir,
      pid: 5,
      pollMs: 1,
      now: () => Date.now() + (polls > 0 ? 60_000 : 0),
      sleep: async () => {
        polls += 1;
      },
    });
    expect(polls).toBeGreaterThanOrEqual(1); // it waited while the folder was young
    release();
  });

  it('tells a live process from a gone one', () => {
    expect(processAlive(process.pid)).toBe(true);
    expect(
      processAlive(1, () => {
        throw Object.assign(new Error('x'), { code: 'EPERM' });
      }),
    ).toBe(true);
    expect(
      processAlive(99999999, () => {
        throw Object.assign(new Error('x'), { code: 'ESRCH' });
      }),
    ).toBe(false);
  });

  it('is taken over from a live process that started after the lock was made (its id was reused), and not from one that started before it', async () => {
    const dir = join(scratch(), LOCK_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), '555');
    const release = await acquireLock({
      dir,
      pid: 6,
      alive: () => true,
      startOf: () => Date.now() + 60_000, // the process with that id started a minute after the lock was made
    });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('6');
    release();
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), '555');
    let clock = 0;
    await expect(
      acquireLock({
        dir,
        pid: 7,
        alive: () => true,
        startOf: () => Date.now() - 60_000, // it started before the lock: a real owner
        waitMs: 100,
        now: () => (clock += 60),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(/still held/);
    // an owner whose start time cannot be read counts as a real owner
    await expect(
      acquireLock({
        dir,
        pid: 8,
        alive: () => true,
        startOf: () => undefined,
        waitMs: 100,
        now: () => (clock += 60),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(/still held/);
  });

  it('removes a takeover guard that a crashed run left behind once it is old, and then takes the stale lock', async () => {
    const folder = scratch();
    const dir = join(folder, LOCK_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), '777');
    mkdirSync(`${dir}.takeover`); // left by a run that crashed in the middle of a takeover
    let polls = 0;
    const release = await acquireLock({
      dir,
      pid: 9,
      pollMs: 1,
      alive: (pid) => pid !== 777,
      now: () => Date.now() + (polls > 0 ? 60_000 : 0),
      sleep: async () => {
        polls += 1;
      },
    });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('9');
    expect(existsSync(`${dir}.takeover`)).toBe(false);
    release();
  });

  it('reads the start time of a process, and answers undefined when it cannot', () => {
    const own = processStart(process.pid);
    expect(own).toBeLessThanOrEqual(Date.now());
    expect(own).toBeGreaterThan(Date.now() - 365 * 86_400_000);
    expect(processStart(process.pid, () => 'not a date')).toBeUndefined();
    expect(
      processStart(process.pid, () => {
        throw new Error('no ps');
      }),
    ).toBeUndefined();
  });

  it('gives exactly one holder at a time when two runs take over ONE stale lock together, in each of 20 rounds', async () => {
    const script = `import { appendFileSync } from 'node:fs';
      import { acquireLock } from ${JSON.stringify(new URL('../scripts/emulator-lock.mjs', import.meta.url).href)};
      const release = await acquireLock({ dir: process.argv[1], pollMs: 5 });
      appendFileSync(process.argv[2], 'start\\n');
      await new Promise((done) => setTimeout(done, 120));
      appendFileSync(process.argv[2], 'end\\n');
      release();`;
    const exited = await new Promise((done) => {
      const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' });
      child.on('exit', () => done(child.pid));
    });
    for (let round = 0; round < 20; round += 1) {
      const folder = scratch();
      const dir = join(folder, LOCK_NAME);
      const log = join(folder, 'log.txt');
      mkdirSync(dir);
      writeFileSync(join(dir, 'pid'), String(exited)); // a stale lock: its owner is gone
      const run = () =>
        new Promise((done) =>
          spawn(process.execPath, ['--input-type=module', '-e', script, dir, log], {
            stdio: 'ignore',
          }).on('exit', done),
        );
      expect(await Promise.all([run(), run()]), `round ${String(round)}`).toEqual([0, 0]);
      const lines = readFileSync(log, 'utf8').trim().split('\n');
      expect(lines, `round ${String(round)}`).toEqual(['start', 'end', 'start', 'end']);
    }
  }, 120_000);

  it('is released when its process crashes with an error, and the next run starts at once', async () => {
    const dir = join(scratch(), LOCK_NAME);
    const script = `import { acquireLock } from ${JSON.stringify(new URL('../scripts/emulator-lock.mjs', import.meta.url).href)};
      await acquireLock({ dir: ${JSON.stringify(dir)} });
      throw new Error('crash');`;
    await new Promise((done) =>
      spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: 'ignore' }).on(
        'exit',
        done,
      ),
    );
    const started = Date.now();
    const release = await acquireLock({ dir, pid: process.pid });
    expect(Date.now() - started).toBeLessThan(5_000);
    release();
  });

  it('lets two runs started together both finish, one after the other and never at the same time', async () => {
    const dir = join(scratch(), LOCK_NAME);
    const log = join(scratch(), 'log.txt');
    const script = `import { appendFileSync } from 'node:fs';
      import { acquireLock } from ${JSON.stringify(new URL('../scripts/emulator-lock.mjs', import.meta.url).href)};
      const release = await acquireLock({ dir: ${JSON.stringify(dir)}, pollMs: 20 });
      appendFileSync(${JSON.stringify(log)}, 'start ' + process.argv[1] + '\\n');
      await new Promise((done) => setTimeout(done, 400));
      appendFileSync(${JSON.stringify(log)}, 'end ' + process.argv[1] + '\\n');
      release();`;
    const run = (name) =>
      new Promise((done) =>
        spawn(process.execPath, ['--input-type=module', '-e', script, name], {
          stdio: 'ignore',
        }).on('exit', done),
      );
    const codes = await Promise.all([run('a'), run('b')]);
    expect(codes).toEqual([0, 0]);
    const lines = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' ')[0]);
    expect(lines).toEqual(['start', 'end', 'start', 'end']);
    expect(existsSync(dir)).toBe(false);
  });

  it('has a default place in the temporary folder', () => {
    expect(lockPath('/tmp/x')).toBe(join('/tmp/x', LOCK_NAME));
  });
});

describe('free ports', () => {
  it('chooses different ports that can be used straight away', async () => {
    const ports = await freePorts(3);
    expect(new Set(ports).size).toBe(3);
    for (const port of ports) {
      await new Promise((done, fail) => {
        const server = createServer().once('error', fail);
        server.listen(port, '127.0.0.1', () => server.close(done));
      });
    }
  });

  it('does not choose a port that something is listening on', async () => {
    const busy = createServer();
    await new Promise((done) => busy.listen(0, '127.0.0.1', done));
    const taken = busy.address().port;
    try {
      for (let i = 0; i < 20; i += 1) expect(await freePorts(2)).not.toContain(taken);
    } finally {
      busy.close();
    }
  });
});

describe('the ported copy of firebase.json', () => {
  it('uses the given ports, an absolute rules path and a relative functions source, and changes nothing else', () => {
    const config = {
      emulators: {
        firestore: { host: '127.0.0.1', port: 8187 },
        ui: { enabled: false },
        auth: { port: 9199 },
      },
      firestore: { rules: 'firestore.rules' },
      functions: { source: 'test/functions-fixture' },
    };
    const out = portedConfig(
      config,
      { firestore: 1111, auth: 2222, functions: 3333 },
      '/repo',
      '/tmp/copy',
    );
    expect(out.emulators.firestore).toEqual({ host: '127.0.0.1', port: 1111 });
    expect(out.emulators.auth).toEqual({ port: 2222 });
    expect(out.emulators.functions).toBeUndefined();
    expect(out.emulators.ui).toEqual({ enabled: false });
    expect(out.firestore.rules).toBe('/repo/firestore.rules');
    expect(out.functions.source).toBe('../../repo/test/functions-fixture'); // relative to the folder of the copy
    expect(config.emulators.firestore.port).toBe(8187);
  });

  it('is written from the real firebase.json to its own folder, which is removed afterwards', () => {
    const { file, remove } = writePortedConfig(root, {
      firestore: 1111,
      auth: 2222,
      functions: 3333,
    });
    const copy = JSON.parse(readFileSync(file, 'utf8'));
    expect([
      copy.emulators.firestore.port,
      copy.emulators.auth.port,
      copy.emulators.functions.port,
    ]).toEqual([1111, 2222, 3333]);
    expect(copy.firestore.rules).toBe(join(root, 'firestore.rules'));
    expect(resolve(dirname(file), copy.functions.source)).toBe(
      join(root, 'test/functions-fixture'),
    );
    remove();
    expect(existsSync(file)).toBe(false);
  });
});

describe('a takeover never removes the lock of another run', () => {
  /** A stale lock of process 777, and an `alive` that lets another run act while the taker is checking it for the second time. */
  const stale = (meanwhile) => {
    const dir = join(scratch(), LOCK_NAME);
    mkdirSync(dir);
    writeFileSync(join(dir, 'pid'), '777');
    let checks = 0;
    const alive = (pid) => {
      if (pid === 777) {
        checks += 1;
        if (checks === 2) meanwhile(dir); // inside the takeover, after the owner's id was read
        return false;
      }
      return true;
    };
    return { dir, alive };
  };

  it('when the stale lock was replaced by a live run between reading its owner and judging it', async () => {
    const { dir, alive } = stale((lock) => {
      rmSync(lock, { recursive: true, force: true });
      mkdirSync(lock);
      writeFileSync(join(lock, 'pid'), '888'); // a live run holds it now
    });
    let clock = 0;
    await expect(
      acquireLock({
        dir,
        pid: 9,
        alive,
        startOf: () => undefined,
        waitMs: 100,
        now: () => (clock += 60),
        sleep: async () => undefined,
      }),
    ).rejects.toThrow(/still held/);
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('888');
  });

  it('when the stale lock vanished between reading its owner and judging it, so nothing is left to remove', async () => {
    const { dir, alive } = stale((lock) => rmSync(lock, { recursive: true, force: true }));
    expect(lockIsAbandoned(dir, alive)).toBe(true); // the first look: a stale lock
    expect(lockIsAbandoned(dir, alive)).toBe(false); // it vanished during the second look
    expect(lockIsAbandoned(dir, alive)).toBe(false); // and there is no lock at all
    const release = await acquireLock({ dir, pid: 9, alive });
    expect(readFileSync(join(dir, 'pid'), 'utf8')).toBe('9');
    release();
  });
});
