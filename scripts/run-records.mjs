// A record of each integration run of this checkout (standard library only), in `.kit-it/`, so that what an interrupted run left can be cleaned up
// later. A record holds the run id, the time, the process ids and whether the run's own clean-up finished; no key and nothing of Stripe's. The
// folder beside it is where that run's emulators write their logs. A run with a process still there is never touched.
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { processAlive, processStart } from './emulator-lock.mjs';

const ID = /^[a-f0-9]{6}$/;
const SLACK_MS = 2_000;
const ACCOUNT = /^acct_[A-Za-z0-9]{6,64}$/;
const isAccount = (value) => typeof value === 'string' && ACCOUNT.test(value);

export const recordsFolder = (root) => join(root, '.kit-it');
const fileOf = (root, id) => join(recordsFolder(root), `${id}.json`);

function read(root, id) {
  try {
    const record = JSON.parse(readFileSync(fileOf(root, id), 'utf8'));
    const usable =
      record.id === id &&
      Number.isInteger(record.since) &&
      typeof record.cleaned === 'boolean' &&
      Array.isArray(record.processes) &&
      record.processes.length > 0 &&
      record.processes.every((p) => Number.isInteger(p?.pid) && Math.abs(p.pid) > 1);
    return usable ? record : undefined;
  } catch {
    return undefined;
  }
}

/** Written whole or not at all: a run can be killed at any moment. */
function write(root, record) {
  const file = fileOf(root, record.id);
  writeFileSync(`${file}.new`, JSON.stringify(record));
  renameSync(`${file}.new`, file);
}

function change(root, id, edit) {
  const record = read(root, id);
  if (record !== undefined) write(root, { ...record, ...edit(record) });
}

/** Records a new run, which has made no object yet, and returns the folder for its logs. */
export function startRun(root, id, { pid = process.pid, now = Date.now } = {}) {
  if (!ID.test(id)) throw new Error('a run id is six hex characters');
  const logs = join(recordsFolder(root), id);
  mkdirSync(logs, { recursive: true });
  const at = now();
  // objects made up to a minute before the recorded time still count, as the two clocks may differ
  write(root, { id, since: Math.floor(at / 1000) - 60, cleaned: true, processes: [{ pid, at }] });
  return logs;
}

/** Adds a process of the run; a negative id stands for a process group. */
export function addProcess(root, id, pid, { now = Date.now } = {}) {
  change(root, id, (record) => ({ processes: [...record.processes, { pid, at: now() }] }));
}

/** From now on the run can have objects at Stripe that need removing. */
export const objectsMayExist = (root, id) => change(root, id, () => ({ cleaned: false }));

/** Records the Stripe account the run works in, once: an id that is not readable is not recorded. */
export function recordAccount(root, id, account) {
  if (isAccount(account)) {
    change(root, id, (record) => (isAccount(record.account) ? {} : { account }));
  }
}

/**
 * Marks the run's objects as cleaned up, only when `account`, the account of the key that looked, is the one recorded for the run. Returns false,
 * and changes nothing, for another account or when either id is missing.
 */
export function markCleaned(root, id, account) {
  if (!isAccount(account) || read(root, id)?.account !== account) return false;
  change(root, id, () => ({ cleaned: true }));
  return true;
}

/** The ids that have a record file, readable or not. */
function recordIds(root) {
  let names;
  try {
    names = readdirSync(recordsFolder(root));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith('.json') && ID.test(name.slice(0, -5)))
    .map((name) => name.slice(0, -5))
    .sort();
}

/**
 * -> [{ id, since, cleaned, account, running }] for every readable record; `running` holds the process ids that are still the run's, and `account`
 * is undefined when the record holds no readable one.
 */
export function readRuns(root, { alive = processAlive, startOf = processStart } = {}) {
  return recordIds(root).flatMap((id) => {
    const record = read(root, id);
    if (record === undefined) return [];
    const running = record.processes
      .filter(({ pid, at }) => {
        if (!alive(pid)) return false;
        const began = startOf(Math.abs(pid));
        return began === undefined || began <= at + SLACK_MS; // later: the id was given to another process
      })
      .map(({ pid }) => pid);
    const { since, cleaned } = record;
    const account = isAccount(record.account) ? record.account : undefined;
    return [{ id, since, cleaned, account, running }];
  });
}

/** Removes the logs of a run, and its record too when nothing is left to clean. */
export function closeRun(root, id) {
  const record = read(root, id);
  if (record === undefined) return false;
  rmSync(join(recordsFolder(root), id), { recursive: true, force: true });
  if (record.cleaned) rmSync(fileOf(root, id), { force: true });
  return record.cleaned;
}

/**
 * Closes every run that has ended. -> { pending: ids whose objects still need cleaning, running: [{ id, pids }], unreadable: ids whose record
 * cannot be read and is left as it is }
 */
export function tidyRuns(root, probes) {
  const pending = [];
  const running = [];
  for (const run of readRuns(root, probes)) {
    if (run.running.length > 0) running.push({ id: run.id, pids: run.running });
    else if (!closeRun(root, run.id)) pending.push(run.id);
  }
  const unreadable = recordIds(root).filter((id) => read(root, id) === undefined);
  return { pending, running, unreadable };
}
