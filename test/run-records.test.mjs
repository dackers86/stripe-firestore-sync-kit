import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addProcess,
  markCleaned,
  objectsMayExist,
  readRuns,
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
    markCleaned(root, 'aaaaaa');
    expect(readRuns(root, none)[0].cleaned).toBe(true);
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
    expect(() => markCleaned(root, 'eeeeee')).not.toThrow();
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
    expect(tidyRuns(root, none)).toEqual({ pending: [], running: [] });
  });
});
