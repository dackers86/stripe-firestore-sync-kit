import { describe, expect, it } from 'vitest';
import { parseArgs, requireSandbox, runEvaluation, runOne } from '../evals/agent-tasks/run.mjs';

const task = (id) => ({
  id,
  start: 'a'.repeat(40),
  patchPath: '/p',
  hiddenPath: '/h',
  scope: ['src/a.ts', 'test/'],
});

describe('parseArgs', () => {
  it('reads each mode and the options, with defaults', () => {
    expect(parseArgs(['--check'])).toMatchObject({
      check: true,
      arm: 'both',
      repeats: 1,
      limitMin: 90,
    });
    expect(
      parseArgs([
        '--agent',
        'local',
        '--model',
        'qwen3.5:9b',
        '--arm',
        'plain',
        '--tasks',
        't01-a,t02-b',
        '--repeats',
        '3',
        '--time-limit-min',
        '45',
        '--out',
        'x/y',
      ]),
    ).toEqual({
      agent: 'local',
      model: 'qwen3.5:9b',
      arm: 'plain',
      tasks: ['t01-a', 't02-b'],
      repeats: 3,
      limitMin: 45,
      out: 'x/y',
    });
    expect(parseArgs(['--summarise', 'r.json'])).toMatchObject({ summarise: 'r.json' });
  });

  it('refuses no mode, two modes, a local run without a model, an agent that is not local and values out of range', () => {
    const bad = [
      [],
      ['--check', '--summarise', 'r.json'],
      ['--agent', 'local'],
      ['--agent', 'remote', '--model', 'm'],
      ['--agent', 'local', '--model'],
      ['--agent', 'local', '--model', 'm', '--arm', 'other'],
      ['--agent', 'local', '--model', 'm', '--repeats', '0'],
      ['--agent', 'local', '--model', 'm', '--repeats', '6'],
      ['--agent', 'local', '--model', 'm', '--time-limit-min', '0'],
      ['--agent', 'local', '--model', 'm', '--time-limit-min', '241'],
      ['--agent', 'local', '--model', '--arm'],
      ['--nope'],
      ['extra'],
    ];
    for (const argv of bad) expect(() => parseArgs(argv), JSON.stringify(argv)).toThrow(/usage/);
  });
});

describe('runOne', () => {
  const work = (events) => ({
    dir: '/work',
    base: 'b1',
    cleanup: async () => events.push('cleanup'),
  });
  const graded = {
    hidden: true,
    suite: true,
    standards: false,
    scope: true,
    files: ['src/a.ts'],
    committed: true,
  };

  it('makes a working copy, runs the agent in it, grades it and answers one result, then removes the working copy', async () => {
    const events = [];
    const result = await runOne(
      { task: task('t01-a-task'), arm: 'guided', rep: 2 },
      {
        make: async (o) => (events.push(`make ${o.arm} ${o.start.slice(0, 3)}`), work(events)),
        agent: async ({ dir }) => (
          events.push(`agent ${dir}`),
          { steps: 7, finished: true, commitMessage: 'fix: x', replies: ['r1', 'r2'] }
        ),
        gradeRun: async (o) => (events.push(`grade ${o.base} ${o.commitMessage} ${o.arm}`), graded),
        now: (() => {
          let t = 0;
          return () => (t += 4000);
        })(),
      },
    );
    expect(events).toEqual(['make guided aaa', 'agent /work', 'grade b1 fix: x guided', 'cleanup']);
    expect(result).toEqual({
      task: 't01-a-task',
      arm: 'guided',
      rep: 2,
      steps: 7,
      finished: true,
      commitMessage: 'fix: x',
      replies: ['r1', 'r2'],
      ...graded,
      seconds: 4,
    });
  });

  it('grades a run whose agent threw as one that changed nothing, says so, and still removes the working copy', async () => {
    const events = [];
    const result = await runOne(
      { task: task('t01-a-task'), arm: 'plain', rep: 1 },
      {
        make: async () => work(events),
        agent: async () => {
          throw new Error('model down');
        },
        gradeRun: async () => ({ ...graded, hidden: false }),
      },
    );
    expect(result).toMatchObject({
      steps: 0,
      finished: false,
      hidden: false,
      error: 'the agent failed to run',
      commitMessage: '',
      replies: [],
    });
    expect(events).toEqual(['cleanup']);
  });

  it('removes the working copy when grading itself fails, and passes the failure on', async () => {
    const events = [];
    await expect(
      runOne(
        { task: task('t01-a-task'), arm: 'plain', rep: 1 },
        {
          make: async () => work(events),
          agent: async () => ({ steps: 1, finished: true, commitMessage: '' }),
          gradeRun: async () => {
            throw new Error('grader broke');
          },
        },
      ),
    ).rejects.toThrow('grader broke');
    expect(events).toEqual(['cleanup']);
  });
});

describe('runEvaluation', () => {
  const run =
    (log) =>
    async ({ task: t, arm, rep }) => (
      log.push(`${t.id}/${arm}/${String(rep)}`),
      { task: t.id, arm, rep, steps: 1, hidden: true }
    );

  it('goes repeat by repeat, task by task, arm by arm, so that stopping early leaves balanced data', async () => {
    const log = [];
    const { results, stopped } = await runEvaluation({
      tasks: [task('t01-a-task'), task('t02-b-task')],
      arms: ['guided', 'plain'],
      repeats: 2,
      run: run(log),
      limitMs: 1e9,
    });
    expect(log).toEqual([
      't01-a-task/guided/1',
      't01-a-task/plain/1',
      't02-b-task/guided/1',
      't02-b-task/plain/1',
      't01-a-task/guided/2',
      't01-a-task/plain/2',
      't02-b-task/guided/2',
      't02-b-task/plain/2',
    ]);
    expect(results).toHaveLength(8);
    expect(stopped).toBeUndefined();
  });

  it('stops starting runs when the time limit is reached, keeps what finished and says why', async () => {
    let t = 0;
    const log = [];
    const { results, stopped } = await runEvaluation({
      tasks: [task('t01-a-task'), task('t02-b-task')],
      arms: ['guided'],
      repeats: 3,
      run: run(log),
      limitMs: 2500,
      now: () => {
        t += 1000;
        return t;
      },
    });
    expect(results.length).toBe(2); // started at 1000; checks at 2000, 3000 (stop after two runs)
    expect(stopped).toBe('time limit');
  });

  it('stops after the agent has failed to run three times in a row, and a good run resets the count', async () => {
    const failing = await runEvaluation({
      tasks: [task('t01-a-task')],
      arms: ['guided'],
      repeats: 5,
      run: async () => ({ steps: 0, error: 'the agent failed to run' }),
      limitMs: 1e9,
    });
    expect(failing.results).toHaveLength(3);
    expect(failing.stopped).toBe('the agent failed to run several times in a row');
    const answers = [true, true, false, true, true]; // error, error, fine, error, error: never three in a row
    let n = 0;
    const flaky = async ({ task: t, arm, rep }) => ({
      task: t.id,
      arm,
      rep,
      steps: 0,
      ...(answers[n++] ? { error: 'the agent failed to run' } : {}),
    });
    const out = await runEvaluation({
      tasks: [task('t01-a-task')],
      arms: ['guided'],
      repeats: 5,
      run: flaky,
      limitMs: 1e9,
    });
    expect(out.results).toHaveLength(5);
    expect(out.stopped).toBeUndefined();
  });

  it('logs one line per run', async () => {
    const lines = [];
    await runEvaluation({
      tasks: [task('t01-a-task')],
      arms: ['plain'],
      repeats: 1,
      run: run([]),
      limitMs: 1e9,
      log: (l) => lines.push(l),
    });
    expect(lines).toEqual(['t01-a-task plain #1: fixed true, steps 1']);
  });
});

describe('requireSandbox', () => {
  it('lets a model run start only where the sandbox is available, and says what it refuses', () => {
    expect(() => requireSandbox(true)).not.toThrow();
    expect(() => requireSandbox(false)).toThrow('needs the operating system sandbox');
    expect(() => requireSandbox(false)).toThrow('refusing to run model-written code');
  });
});
