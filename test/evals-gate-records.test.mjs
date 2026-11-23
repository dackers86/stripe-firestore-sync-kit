import { describe, expect, it } from 'vitest';
import { assemble, assembleBaseline } from '../scripts/evals-gate-records.mjs';
import {
  BASE_REASONS,
  TASKS,
  baselineFile,
  facts,
  guidance,
  records,
} from './support/evals-gate-fixtures.mjs';

describe('assemble', () => {
  it('reads the records of a run into its facts, standards and smoke numbers, and the held-out numbers when they are there', () => {
    const run = assemble(records());
    expect(run.facts).toEqual(facts);
    expect(run.standards).toEqual({ passed: 30, total: 36, reasons: BASE_REASONS });
    expect(Object.keys(run.smoke)).toEqual(TASKS);
    expect(run.heldout).toBeUndefined();
  });

  it('refuses a kind that is not known, one that is given twice, and records made with different setups', () => {
    expect(() => assemble([{ kind: 'other' }])).toThrow(/valid kind/);
    expect(() => assemble([...records(), records()[0]])).toThrow(/twice/);
    const other = records();
    other[1].temperature = 0;
    expect(() => assemble(other)).toThrow(/same setup/);
  });

  it('keeps only the counts and the reasons of a task, and at most 20 reasons that are strings', () => {
    const rs = records();
    rs[1].arms.guided[TASKS[0]].reasons = [
      ...Array.from({ length: 30 }, () => 'commit-wip'),
      7,
      null,
    ];
    rs[1].arms.guided[TASKS[0]].replies = ['x'];
    const cell = assemble(rs).smoke[TASKS[0]];
    expect(cell.reasons).toHaveLength(20);
    expect(Object.keys(cell).sort()).toEqual([
      'finished',
      'hidden',
      'reasons',
      'runs',
      'scope',
      'standards',
      'suite',
    ]);
  });
});

describe('assembleBaseline', () => {
  it('reads a baseline, and null for no baseline yet', () => {
    expect(assembleBaseline({ schemaVersion: 1, baseline: null })).toBeNull();
    const read = assembleBaseline(baselineFile());
    expect(read.standards.guided).toEqual({ runs: 2, passed: [30, 28], reasons: BASE_REASONS });
    expect(read.guidance).toEqual(guidance);
  });

  it('refuses another version, a file that is not an object, and a baseline that is not valid', () => {
    for (const bad of [
      { schemaVersion: 2, baseline: null },
      [],
      'x',
      undefined,
      { schemaVersion: 1 },
      { schemaVersion: 1, baseline: 5 },
    ]) {
      expect(() => assembleBaseline(bad), JSON.stringify(bad)).toThrow();
    }
  });
});
