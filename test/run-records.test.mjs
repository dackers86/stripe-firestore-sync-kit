import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addProcess,
  markCleaned,
  objectsMayExist,
  readRuns,
  recordAccount,
  recordsFolder,
  startRun,
  tidyRuns,
} from '../scripts/run-records.mjs';

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'run-records-test-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const NOW = 1_800_000_000_000;
const ACCOUNT = 'acct_madeup0001';
const none = { alive: () => false, startOf: () => undefined };
const only = (...pids) => ({ alive: (pid) => pids.includes(pid), startOf: () => undefined });

function start(id, pid = 100) {
  const logs = startRun(root, id, { pid, now: () => NOW });
  writeFileSync(join(logs, 'firestore-debug.log'), 'x');
  return logs;
}

describe('the record of an integration run', () => {
  it('holds the id, the time and the processes, and no object until the tests start', () => {
    const logs = start('aaaaaa');
    expect(logs).toBe(join(recordsFolder(root), 'aaaaaa'));
    expect(readRuns(root, none)).toEqual([
      { id: 'aaaaaa', since: NOW / 1000 - 60, cleaned: true, running: [] },
    ]);
    objectsMayExist(root, 'aaaaaa');
    expect(readRuns(root, none)[0].cleaned).toBe(false);
    recordAccount(root, 'aaaaaa', ACCOUNT);
    expect(readRuns(root, none)[0]).toMatchObject({ account: ACCOUNT, cleaned: false });
    expect(markCleaned(root, 'aaaaaa', ACCOUNT)).toBe(true);
    expect(readRuns(root, none)[0].cleaned).toBe(true);
  });

  it('is not marked cleaned for another account, so it stays', () => {
    start('aaaaaa');
    objectsMayExist(root, 'aaaaaa');
    recordAccount(root, 'aaaaaa', ACCOUNT);
    expect(markCleaned(root, 'aaaaaa', 'acct_another01')).toBe(false);
    expect(tidyRuns(root, none).pending).toEqual(['aaaaaa']);
    expect(readRuns(root, none)[0]).toMatchObject({ account: ACCOUNT, cleaned: false });
  });

  it('is not marked cleaned while it or the key has no readable account id', () => {
    start('aaaaaa');
    objectsMayExist(root, 'aaaaaa');
    for (const given of [undefined, ACCOUNT])
      expect(markCleaned(root, 'aaaaaa', given)).toBe(false);
    for (const bad of [undefined, '', 'cus_1', 7]) recordAccount(root, 'aaaaaa', bad);
    expect(readRuns(root, none)[0].account).toBeUndefined();
    recordAccount(root, 'aaaaaa', ACCOUNT);
    expect(markCleaned(root, 'aaaaaa', undefined)).toBe(false);
    expect(tidyRuns(root, none).pending).toEqual(['aaaaaa']);
  });

  it('keeps the account recorded first', () => {
    start('aaaaaa');
    recordAccount(root, 'aaaaaa', ACCOUNT);
    recordAccount(root, 'aaaaaa', 'acct_another01');
    expect(readRuns(root, none)[0].account).toBe(ACCOUNT);
  });

  it('counts a run as running while any process it recorded is there, also a process group', () => {
    start('aaaaaa', 100);
    addProcess(root, 'aaaaaa', -200, { now: () => NOW });
    addProcess(root, 'aaaaaa', 300, { now: () => NOW });
    for (const pid of [100, -200, 300]) expect(readRuns(root, only(pid))[0].running).toEqual([pid]);
  });

  it('does not count a process id that now belongs to a process started later', () => {
    start('aaaaaa', 100);
    const reused = { alive: () => true, startOf: () => NOW + 60_000 };
    expect(readRuns(root, reused)[0].running).toEqual([]);
  });

  it('ignores a file that is no record, and a record of no run changes nothing', () => {
    start('aaaaaa');
    for (const [name, text] of [
      ['bbbbbb.json', 'not json'],
      ['cccccc.json', '{"id":"aaaaaa","since":1,"cleaned":false,"processes":[]}'],
      ['dddddd.json', '{"id":"dddddd","since":1,"cleaned":false,"processes":[]}'],
      ['notes.json', '{}'],
    ])
      writeFileSync(join(recordsFolder(root), name), text);
    expect(readRuns(root, none).map((run) => run.id)).toEqual(['aaaaaa']);
    expect(markCleaned(root, 'eeeeee', ACCOUNT)).toBe(false);
    expect(() => startRun(root, '../x')).toThrow();
  });
});

describe('tidying the records of earlier runs', () => {
  it('removes the logs of runs that ended, forgets those with nothing to clean, and leaves a running one whole', () => {
    const ended = start('aaaaaa', 100);
    objectsMayExist(root, 'aaaaaa');
    const clean = start('bbbbbb', 101);
    const active = start('cccccc', 102);
    objectsMayExist(root, 'cccccc');
    writeFileSync(join(root, 'firestore-debug.log'), 'not made in a run folder');
    expect(tidyRuns(root, only(102))).toEqual({
      pending: ['aaaaaa'],
      running: [{ id: 'cccccc', pids: [102] }],
      unreadable: [],
    });
    expect([ended, clean, active].map((folder) => existsSync(folder))).toEqual([
      false,
      false,
      true,
    ]);
    expect(readRuns(root, none).map((run) => run.id)).toEqual(['aaaaaa', 'cccccc']);
    expect(existsSync(join(root, 'firestore-debug.log'))).toBe(true);
  });

  it('has nothing to do where no run was ever recorded', () => {
    expect(tidyRuns(root, none)).toEqual({ pending: [], running: [], unreadable: [] });
  });

  it('keeps a record it cannot read, with its logs, and names it', () => {
    const logs = start('aaaaaa');
    writeFileSync(join(recordsFolder(root), 'aaaaaa.json'), 'not json');
    expect(tidyRuns(root, none)).toEqual({ pending: [], running: [], unreadable: ['aaaaaa'] });
    expect(existsSync(logs)).toBe(true);
    expect(existsSync(join(recordsFolder(root), 'aaaaaa.json'))).toBe(true);
  });
});
