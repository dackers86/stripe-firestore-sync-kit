// The verdict of a block study, on recorded runs made up for each case.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseBlocks } from '../evals/agent-tasks/lib/blocks.mjs';
import { formatVerdict, verdict } from '../evals/agent-tasks/lib/verdict.mjs';
import { loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';

const runner = fileURLToPath(new URL('../evals/agent-tasks/run.mjs', import.meta.url));
const TASKS = ['t01-one-task', 't02-two-task'];
const blocks = parseBlocks('One.\n\nTwo.\n');
const ARMS = ['guided', 'plain', 'minus-b01', 'minus-b02'];

/**
 * Recorded runs: five of each task and arm. Every run passes every check, except that `plain` fixes nothing and the arm without the second block
 * breaks one commit check. `change(row)` alters a row, or drops it by answering undefined.
 */
function rows(change = (row) => row, tasks = TASKS) {
  return tasks.flatMap((task) =>
    ARMS.flatMap((arm) =>
      [1, 2, 3, 4, 5].flatMap((rep) => {
        const row = change({
          task,
          arm,
          rep,
          steps: rep,
          finished: true,
          replies: ['{"tool":"finish"}'],
          hidden: arm !== 'plain',
          suite: true,
          standards: !(arm === 'minus-b02' && task === 't02-two-task' && rep === 3),
          scope: true,
        });
        return row === undefined ? [] : [row];
      }),
    ),
  );
}
const file = (results = rows(), over = {}) => ({
  model: 'local-model',
  modelDigest: 'abc123',
  temperature: 0.7,
  harnessSha: 'a'.repeat(40),
  guidanceSha: null,
  study: { kind: 'blocks', commit: 'b'.repeat(40), blocks },
  results,
  ...over,
});
const judge = (...files) => verdict({ files, tasks: TASKS });
const reasons = (...files) => {
  const result = judge(...files);
  expect(result.listed).toBe(false);
  expect(result).not.toHaveProperty('blocks');
  return result.reasons.join('\n');
};

describe('a study that is large enough', () => {
  it('names as candidate only a block whose removal changed no count', () => {
    const result = judge(file());
    expect(result.blocks.map((b) => [b.id, b.candidate])).toEqual([
      ['b01', true],
      ['b02', false],
    ]);
    expect(result.blocks[1].differs).toEqual(['t02-two-task: commit check 4 of 5 against 5 of 5']);
    const text = formatVerdict(result);
    expect(text).toContain('- b01, lines 1 to 1 of AGENTS.md: One.');
    expect(text).toContain('not prove that it is useless');
    expect(text).not.toMatch(/- b02, lines 3 to 3 of AGENTS\.md: Two\./);
  });

  it.each(['hidden', 'suite', 'standards', 'scope', 'finished'])(
    'keeps a block whose removal changed the count of %s in one run',
    (key) => {
      const changed = rows((r) =>
        r.arm === 'minus-b01' && r.task === 't01-one-task' && r.rep === 1
          ? { ...r, [key]: false }
          : r,
      );
      expect(judge(file(changed)).blocks[0].candidate).toBe(false);
    },
  );

  it('does not judge the steps', () => {
    const slower = rows((r) => (r.arm === 'minus-b01' ? { ...r, steps: 25 } : r));
    expect(judge(file(slower)).blocks[0].candidate).toBe(true);
  });

  it('can be saved in several files', () => {
    const one = file(rows().filter((r) => r.task === 't01-one-task'));
    const two = file(rows().filter((r) => r.task === 't02-two-task'));
    expect(judge(one, two)).toEqual(judge(file()));
  });
});

describe('a study that gives no list', () => {
  it('has a temperature of 0', () => {
    expect(reasons(file(rows(), { temperature: 0 }))).toContain('the temperature is 0');
  });

  it('lacks a run, a task or an arm', () => {
    const lacking = rows((r) => (r.arm === 'minus-b02' && r.rep === 5 ? undefined : r));
    expect(reasons(file(lacking))).toContain('2 of 8 pairs of task and arm have fewer than 5');
    expect(reasons(file(rows(undefined, ['t01-one-task'])))).toContain('4 of 8 pairs');
    expect(reasons(file(rows((r) => (r.arm === 'plain' ? undefined : r))))).toContain('2 of 8');
  });

  it('counts no run in which the agent failed to run', () => {
    const failed = rows((r) => (r.rep === 1 && r.arm === 'guided' ? { ...r, error: 'x' } : r));
    expect(reasons(file(failed))).toContain('fewer than 5 runs without an error');
  });

  it('has more runs of one pair than of another', () => {
    const extra = { ...rows()[0], rep: 6 };
    expect(reasons(file([...rows(), extra]))).toContain('the same number of runs');
  });

  it('was saved without the replies', () => {
    const silent = rows((r) => (r.rep === 2 && r.arm === 'plain' ? { ...r, replies: [] } : r));
    expect(reasons(file(silent))).toContain('without the replies');
  });

  it('has a full arm that fixes fewer than half of the tasks in most of its runs', () => {
    const weak = rows((r) => (r.arm === 'guided' && r.rep <= 3 ? { ...r, hidden: false } : r));
    expect(reasons(file(weak))).toContain('fixes 0 of 2 tasks');
    const half = rows((r) =>
      r.arm === 'guided' && r.task === 't01-one-task' ? { ...r, hidden: false } : r,
    );
    expect(judge(file(half)).listed).toBe(true);
  });

  it('never differs with and without the guidance, so every block would look removable', () => {
    const same = rows((r) => ({ ...r, hidden: true, standards: true }));
    expect(reasons(file(same))).toContain('never differ');
  });
});

describe('files that are not counted', () => {
  it.each([
    ['model', 'other'],
    ['modelDigest', 'def456'],
    ['temperature', 0.9],
    ['harnessSha', 'c'.repeat(40)],
    ['guidanceSha', 'd'.repeat(40)],
    ['study', { kind: 'blocks', commit: 'e'.repeat(40), blocks }],
  ])('differ in %s', (key, value) => {
    expect(() => judge(file(), file([], { [key]: value }))).toThrow(`differ in ${key}`);
  });

  it('are no block study, repeat a run, or hold an unknown task or arm', () => {
    expect(() => judge(file(rows(), { study: undefined }))).toThrow('block study');
    expect(() => judge()).toThrow('no saved run');
    expect(() => judge(file(), file())).toThrow('the same run is there twice');
    for (const bad of [{ task: 't09-else' }, { arm: 'minus-b09' }]) {
      expect(() => judge(file([{ ...rows()[0], ...bad }]))).toThrow('does not have');
    }
  });
});

describe('run.mjs --verdict', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verdict-'));
  const save = (name, content) => {
    writeFileSync(join(dir, name), JSON.stringify(content));
    return join(dir, name);
  };
  const start = (paths) =>
    spawnSync(process.execPath, [runner, '--verdict', paths], { encoding: 'utf8' });

  it('judges saved files against all tasks of the repository, without a model', () => {
    const all = loadTasks(
      fileURLToPath(new URL('../evals/agent-tasks/tasks', import.meta.url)),
    ).map((t) => t.id);
    const done = start(save('all.json', file(rows(undefined, all))));
    expect(done.status).toBe(0);
    expect(done.stdout).toContain('- b01, lines 1 to 1 of AGENTS.md');
    const part = start(save('part.json', file(rows(undefined, all.slice(0, 1)))));
    expect(part.stdout).toContain('No list of lines to remove:');
  });

  it('ends with 2 for files it cannot count', () => {
    const done = start(save('none.json', { results: [] }));
    expect(done.status).toBe(2);
    expect(done.stderr).toContain('block study');
  });
});
