// A lock and free ports for the emulator runners (scripts/test-emulator.mjs and scripts/test-integration.mjs).
//
// Two runs on one machine used to collide on the fixed ports of firebase.json. Now a run takes a lock (a folder made in one atomic step, which holds
// the process id of its owner), chooses free ports, writes a copy of firebase.json that uses them and runs the emulators with that copy. A run that
// crashes leaves its lock behind, but the next run sees that the owner is gone and takes it over. The lock and the ports hold no secret and the
// code never reads or writes a Stripe key.
// Known limit: a takeover is guarded by a short folder (`<lock>.takeover`) that expires after 10 seconds. If a run crashes exactly while it holds that
// guard, and a second run removes the expired guard at the very moment a third run takes it, two runs can pass the check together. The emulators then
// fail loudly on their ports. The free ports are chosen before the emulators bind them, so another program could take one in between; the emulators
// fail loudly then too.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers';
import { join, relative, resolve } from 'node:path';

export const LOCK_NAME = 'kit-emulator.lock.d';
/** A lock folder with no process id file is given this long to get one before it counts as abandoned. */
const PID_GRACE_MS = 10_000;
/** The start time of a process is read to the second, so a process counts as started after the lock only when it started this much later. */
const START_SLACK_MS = 2_000;

export const lockPath = (tmp = tmpdir()) => join(tmp, LOCK_NAME);

/** True when a process with this id exists (this machine, any owner). */
export function processAlive(pid, kill = process.kill) {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM'; // it exists but belongs to someone else
  }
}

/** When the process started, in milliseconds since the epoch, or undefined when it cannot be read (`ps` missing or its answer not a date). */
export function processStart(pid, run = execFileSync) {
  try {
    const out = run('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const time = Date.parse(String(out).trim());
    return Number.isNaN(time) ? undefined : time;
  } catch {
    return undefined;
  }
}

const sleepMs = (ms) => new Promise((done) => setTimeout(done, ms));

function ownerOf(dir) {
  try {
    const pid = Number.parseInt(readFileSync(join(dir, 'pid'), 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * True when the lock folder belongs to a process that is gone, or whose id now belongs to a process that started after the lock was made (the id was
 * reused), or never got a process id file and is old. An owner whose start time cannot be read counts as a real owner. A lock that is not there,
 * or that changed hands while it was looked at, is not abandoned: there is nothing that may be removed, and the next attempt looks again.
 */
export function lockIsAbandoned(dir, alive = processAlive, startOf = processStart, now = Date.now) {
  const pid = ownerOf(dir);
  try {
    if (pid === undefined) return now() - statSync(dir).mtimeMs > PID_GRACE_MS;
    if (!alive(pid)) return ownerOf(dir) === pid; // a run that is gone cannot release it: if it still holds it, it is left behind
    const stats = statSync(dir);
    const made = stats.birthtimeMs > 0 ? stats.birthtimeMs : stats.mtimeMs;
    const began = startOf(pid);
    return began !== undefined && began > made + START_SLACK_MS && ownerOf(dir) === pid;
  } catch {
    return false; // the folder vanished: another run may be making its own lock in its place
  }
}

/**
 * Removes an abandoned lock, and only that. Every run that wants to remove one first takes a second, short-lived guard folder, and checks again inside
 * it that the lock is still abandoned: so a run can never remove a lock that another run made after the first check. A guard left by a crashed run is
 * removed once it is old.
 */
function takeOver(dir, alive, startOf, now) {
  const guard = `${dir}.takeover`;
  try {
    mkdirSync(guard);
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error;
    try {
      if (now() - statSync(guard).mtimeMs > PID_GRACE_MS)
        rmSync(guard, { recursive: true, force: true });
    } catch {
      // gone already
    }
    return; // another run is taking over: look again
  }
  try {
    if (lockIsAbandoned(dir, alive, startOf, now)) rmSync(dir, { recursive: true, force: true });
  } finally {
    rmSync(guard, { recursive: true, force: true });
  }
}

/**
 * Takes the lock, waiting while another live run holds it, and resolves a `release` function. `onWait()` is called once, when the first wait starts.
 * Rejects after `waitMs` (default 40 minutes). `release` removes the lock only when this process still owns it, and a second call does nothing.
 * The lock is also released when the process exits or is stopped by SIGINT or SIGTERM; after a crash or SIGKILL the next run takes it over.
 */
export async function acquireLock({
  dir = lockPath(),
  pid = process.pid,
  alive = processAlive,
  startOf = processStart,
  now = Date.now,
  sleep = sleepMs,
  pollMs = 500,
  waitMs = 40 * 60 * 1000,
  onWait = () => undefined,
} = {}) {
  const started = now();
  let said = false;
  for (;;) {
    try {
      mkdirSync(dir);
      writeFileSync(join(dir, 'pid'), String(pid));
      break;
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      if (lockIsAbandoned(dir, alive, startOf, now)) {
        takeOver(dir, alive, startOf, now);
        await sleep(Math.min(pollMs, 10)); // a short pause, so that runs that lost the takeover do not spin
        continue;
      }
      if (!said) {
        said = true;
        onWait();
      }
      if (now() - started >= waitMs) {
        throw new Error('the emulator lock is still held by another run', { cause: error });
      }
      await sleep(pollMs);
    }
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (ownerOf(dir) === pid) rmSync(dir, { recursive: true, force: true });
    process.off('exit', release);
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  };
  const onSignal = (signal) => {
    release();
    process.kill(process.pid, signal);
  };
  process.on('exit', release);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  return release;
}

/** Chooses `count` different free TCP ports on `host`. The ports are free when this resolves; another program could still take one before it is used. */
export async function freePorts(count, host = '127.0.0.1') {
  const servers = [];
  try {
    for (let i = 0; i < count; i += 1) {
      const server = createServer();
      await new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(0, host, done);
      });
      servers.push(server);
    }
    return servers.map((server) => server.address().port);
  } finally {
    await Promise.all(servers.map((server) => new Promise((done) => server.close(done))));
  }
}

/**
 * A copy of the firebase.json object that uses the given ports (`{ firestore, auth, functions }`, each optional), for a copy that lives in `folder`.
 * The rules file is an absolute path, and the functions source is a path relative to `folder` (the Firebase CLI reads a source path as relative to the
 * folder of the configuration file). Nothing else changes.
 */
export function portedConfig(config, ports, root, folder = root) {
  const emulators = { ...config.emulators };
  for (const [name, port] of Object.entries(ports)) {
    if (emulators[name] !== undefined) emulators[name] = { ...emulators[name], port };
  }
  const out = { ...config, emulators };
  if (config.firestore?.rules !== undefined) {
    out.firestore = { ...config.firestore, rules: resolve(root, config.firestore.rules) };
  }
  if (config.functions?.source !== undefined) {
    out.functions = {
      ...config.functions,
      source: relative(folder, resolve(root, config.functions.source)),
    };
  }
  return out;
}

/** Writes the ported copy of `<root>/firebase.json` to a new temporary folder. Resolves `{ file, remove }`; `remove()` deletes the folder. */
export function writePortedConfig(root, ports) {
  const config = JSON.parse(readFileSync(join(root, 'firebase.json'), 'utf8'));
  const folder = mkdtempSync(join(tmpdir(), 'kit-emulator-'));
  const file = join(folder, 'firebase.json');
  writeFileSync(file, JSON.stringify(portedConfig(config, ports, root, folder)));
  return { file, remove: () => rmSync(folder, { recursive: true, force: true }) };
}
