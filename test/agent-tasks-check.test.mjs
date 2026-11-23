import { describe, expect, it } from 'vitest';
import { check } from '../evals/agent-tasks/run.mjs';

const task = (id) => ({
  id,
  start: 'a'.repeat(40),
  patchPath: '/p',
  hiddenPath: '/h',
  scope: ['src/a.ts', 'test/'],
});

describe('check', () => {
  const make = (events) => async () => ({
    dir: '/w',
    base: 'b',
    cleanup: async () => events.push('cleanup'),
  });
  const ok = { hidden: true, suite: true, standards: true, scope: true };
  const agents = [
    ['null', async () => ({ commitMessage: '' })],
    ['reference', async () => ({ commitMessage: 'fix: x' })],
  ];
  const gate = (answers, events = []) =>
    check({
      tasks: [task('t01-a-task')],
      make: make(events),
      agents,
      gradeRun: async ({ commitMessage }) => answers[commitMessage === '' ? 'null' : 'reference'],
    });

  it('passes when the null agent fails the hidden test and the reference agent passes every check, with a fresh working copy for each', async () => {
    const events = [];
    expect(await gate({ null: { ...ok, hidden: false }, reference: ok }, events)).toEqual([]);
    expect(events).toEqual(['cleanup', 'cleanup']);
  });

  it('names the task and the check for each problem: a hidden test that passes without a fix, and each check that the reference fix fails', async () => {
    expect(await gate({ null: ok, reference: { ...ok, hidden: false, scope: false } })).toEqual([
      't01-a-task: the hidden test passes without any fix',
      't01-a-task: the reference fix fails the hidden check',
      't01-a-task: the reference fix fails the scope check',
    ]);
    expect(
      await gate({
        null: { ...ok, hidden: false },
        reference: { ...ok, suite: false, standards: false },
      }),
    ).toEqual([
      't01-a-task: the reference fix fails the suite check',
      't01-a-task: the reference fix fails the standards check',
    ]);
  });

  it('removes the working copy even when grading throws', async () => {
    const events = [];
    await expect(
      check({
        tasks: [task('t01-a-task')],
        make: make(events),
        agents,
        gradeRun: async () => {
          throw new Error('boom');
        },
      }),
    ).rejects.toThrow('boom');
    expect(events).toEqual(['cleanup']);
  });
});

describe('check with the guidance of a candidate commit', () => {
  it('builds each working copy from that commit and grades with the trusted checker', async () => {
    const made = [];
    const graded = [];
    const files = [{ path: 'scripts/standards-check.mjs', data: Buffer.from('trusted') }];
    const problems = await check({
      tasks: [task('t01-a-task')],
      guidanceFrom: 'd'.repeat(40),
      trustedFiles: files,
      make: async (o) => (
        made.push(o.guidanceFrom),
        { dir: '/w', base: 'b', cleanup: async () => {} }
      ),
      agents: [['reference', async () => ({ commitMessage: 'fix: x' })]],
      gradeRun: async (o) => (
        graded.push(o.trustedFiles),
        { hidden: true, suite: true, standards: true, scope: true }
      ),
    });
    expect(problems).toEqual([]);
    expect(made).toEqual(['d'.repeat(40)]);
    expect(graded).toEqual([files]);
  });
});

describe('check in the plain arm', () => {
  const ok = { hidden: true, suite: true, standards: true, scope: true };
  const seen = [];
  const make = async ({ arm }) => ({
    dir: '/w',
    base: 'b',
    cleanup: async () => seen.push(`cleanup ${arm}`),
  });

  it('makes each working copy and grades each run in the arm of its agent, and names the plain arm in a problem', async () => {
    seen.length = 0;
    const agents = [['reference-plain', async () => ({ commitMessage: 'fix: x' }), 'plain']];
    const problems = await check({
      tasks: [task('t01-a-task')],
      make,
      agents,
      gradeRun: async (o) => (seen.push(`grade ${o.arm}`), { ...ok, suite: false }),
    });
    expect(seen).toEqual(['grade plain', 'cleanup plain']);
    expect(problems).toEqual([
      't01-a-task: the reference fix fails the suite check in the plain arm',
    ]);
  });
});
