// A lock and free ports for the emulator runners (scripts/test-emulator.mjs and scripts/test-integration.mjs).
//
// Two runs on one machine used to collide on the fixed ports of firebase.json. Now a run takes a lock (a folder made in one atomic step, which holds
// the process id of its owner), chooses free ports, writes a copy of firebase.json that uses them and runs the emulators with that copy. A run that
// crashes leaves its lock behind, but the next run sees that the owner is gone and takes it over. The lock and the ports hold no secret and the
// code never reads or writes a Stripe key.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers';
import { join, relative, resolve } from 'node:path';

export const LOCK_NAME = 'kit-emulator.lock.d';
/** A lock folder with no process id file is given this long to get one before it counts as abandoned. */
const PID_GRACE_MS = 10_000;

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

const sleepMs = (ms) => new Promise((done) => setTimeout(done, ms));

function ownerOf(dir) {
  try {
    const pid = Number.parseInt(readFileSync(join(dir, 'pid'), 'utf8'), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/** True when the lock folder belongs to a process that is gone, or never got a process id file and is old. */
function abandoned(dir, alive, now) {
  const pid = ownerOf(dir);
  if (pid !== undefined) return !alive(pid);
  try {
    return now() - statSync(dir).mtimeMs > PID_GRACE_MS;
  } catch {
    return true; // the folder vanished: nothing holds it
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
      if (abandoned(dir, alive, now)) {
        rmSync(dir, { recursive: true, force: true });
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
