import { describe, expect, it } from 'vitest';
import { formatTable, summarise } from '../evals/agent-tasks/lib/report.mjs';

const r = (task, arm, over = {}) => ({
  task,
  arm,
  hidden: false,
  suite: true,
  standards: false,
  scope: true,
  finished: true,
  steps: 5,
  ...over,
});

describe('summarise', () => {
  it('counts each check per task and arm, and keeps the steps of every run', () => {
    const s = summarise([
      r('t01-a', 'guided', { hidden: true, standards: true, steps: 4 }),
      r('t01-a', 'guided', { hidden: true, steps: 9 }),
      r('t01-a', 'guided', { finished: false, scope: false, steps: 25 }),
      r('t01-a', 'plain', { steps: 7 }),
    ]);
    expect(s.guided['t01-a']).toEqual({
      runs: 3,
      hidden: 2,
      suite: 3,
      standards: 1,
      scope: 2,
      finished: 2,
      steps: [4, 9, 25],
    });
    expect(s.plain['t01-a']).toEqual({
      runs: 1,
      hidden: 0,
      suite: 1,
      standards: 0,
      scope: 1,
      finished: 1,
      steps: [7],
    });
  });
  it('is empty for no results', () => {
    expect(summarise([])).toEqual({});
  });
});

describe('formatTable', () => {
  const results = [
    r('t02-b', 'guided', { hidden: true, standards: true, steps: 3 }),
    r('t01-a', 'guided', { hidden: true, steps: 6 }),
    r('t01-a', 'guided', { steps: 8 }),
    r('t01-a', 'plain', { steps: 25, finished: false }),
  ];
  const table = formatTable(results);
  const rows = table.split('\n');

  it('has a header, one row per task and arm in order, and a total row for each arm', () => {
    expect(rows[0]).toContain('| Task | Arm | Runs | Fixed (hidden test)');
    expect(rows.slice(2).map((l) => l.split('|')[1].trim())).toEqual([
      't01-a',
      't02-b',
      '**all tasks**',
      't01-a',
      '**all tasks**',
    ]);
    expect(rows[2]).toBe(
      '| t01-a | guided | 2 | 1 of 2 | 2 of 2 | 0 of 2 | 2 of 2 | 2 of 2 | 6, 8 |',
    );
    expect(rows[4]).toBe(
      '| **all tasks** | **guided** | **3** | **2 of 3** | **3 of 3** | **1 of 3** | **3 of 3** | **3 of 3** | |',
    );
    expect(rows[5]).toBe('| t01-a | plain | 1 | 0 of 1 | 1 of 1 | 0 of 1 | 1 of 1 | 0 of 1 | 25 |');
  });

  it('gives counts only, never a percentage', () => {
    expect(table).not.toMatch(/%|percent/i);
    expect(formatTable([])).not.toMatch(/%/);
    expect(formatTable([]).split('\n')).toHaveLength(2);
  });
});
