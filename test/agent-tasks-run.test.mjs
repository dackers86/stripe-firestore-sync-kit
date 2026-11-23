import { mkdirSync, mkdtempSync, realpathSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  parseArgs,
  recordRun,
  requireSandbox,
  resolveTasksDir,
  runEvaluation,
  runOne,
} from '../evals/agent-tasks/run.mjs';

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
      temperature: 0,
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

describe('a held-out set of tasks', () => {
  it('reads --tasks-dir with a folder, and refuses it without one', () => {
    expect(parseArgs(['--check', '--tasks-dir', '/somewhere/else'])).toMatchObject({
      check: true,
      tasksDir: '/somewhere/else',
    });
    expect(() => parseArgs(['--check', '--tasks-dir'])).toThrow(/usage/);
  });

  const area = () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'td-')));
    const repo = join(base, 'repo');
    mkdirSync(join(repo, 'evals', 'tasks'), { recursive: true });
    mkdirSync(join(base, 'held-out', 'tasks'), { recursive: true });
    return { base, repo, fallback: join(repo, 'evals', 'tasks') };
  };

  it('uses the tasks of the repository by default, and any folder outside the repository when asked', () => {
    const { base, repo, fallback } = area();
    expect(resolveTasksDir(undefined, { repo, fallback })).toBe(fallback);
    expect(resolveTasksDir(join(base, 'held-out', 'tasks'), { repo, fallback })).toBe(
      join(base, 'held-out', 'tasks'),
    );
  });

  it('refuses a folder inside the repository, where a held-out set would be committed by accident', () => {
    const { repo, fallback } = area();
    mkdirSync(join(repo, 'a'));
    for (const inside of [
      repo,
      fallback,
      join(repo, 'evals'),
      join(repo, 'a', '..', 'evals'),
      `${repo}/evals/tasks/`,
    ]) {
      expect(() => resolveTasksDir(inside, { repo, fallback }), inside).toThrow(
        /outside the repository/,
      );
    }
  });

  it('refuses a link from outside that leads into the repository, also through a linked parent, and a link that leads out is fine', () => {
    const { base, repo, fallback } = area();
    symlinkSync(fallback, join(base, 'link-to-tasks'));
    symlinkSync(join(repo, 'evals'), join(base, 'link-to-evals'));
    symlinkSync(repo, join(base, 'link-to-repo'));
    for (const via of [
      join(base, 'link-to-tasks'),
      join(base, 'link-to-evals', 'tasks'),
      join(base, 'link-to-repo', 'evals', 'tasks'),
      join(base, 'link-to-repo'),
    ]) {
      expect(() => resolveTasksDir(via, { repo, fallback }), via).toThrow(/outside the repository/);
    }
    symlinkSync(join(base, 'held-out', 'tasks'), join(repo, 'link-out'));
    expect(resolveTasksDir(join(repo, 'link-out'), { repo, fallback: '/x' })).toBe(
      join(base, 'held-out', 'tasks'),
    ); // a link inside the repository that leads out is a held-out set, which is where it really is
  });

  it('works when the repository itself is reached through a link', () => {
    const { base, repo, fallback } = area();
    symlinkSync(repo, join(base, 'repo-link'));
    expect(() => resolveTasksDir(fallback, { repo: join(base, 'repo-link'), fallback })).toThrow(
      /outside the repository/,
    );
    expect(
      resolveTasksDir(join(base, 'held-out', 'tasks'), { repo: join(base, 'repo-link'), fallback }),
    ).toBe(join(base, 'held-out', 'tasks'));
  });

  it('refuses a folder that does not exist, saying so', () => {
    const { base, repo, fallback } = area();
    expect(() => resolveTasksDir(join(base, 'nowhere'), { repo, fallback })).toThrow(
      /does not exist/,
    );
  });
});

describe('the options of a gate run', () => {
  const SHA = 'c'.repeat(40);
  it('reads --guidance-from, --temperature and --results-line, with defaults that change nothing', () => {
    expect(parseArgs(['--check'])).not.toHaveProperty('guidanceFrom');
    expect(parseArgs(['--check'])).not.toHaveProperty('resultsLine');
    expect(parseArgs(['--check']).temperature).toBe(0);
    expect(
      parseArgs([
        '--agent',
        'local',
        '--model',
        'm',
        '--guidance-from',
        SHA,
        '--temperature',
        '0.7',
        '--results-line',
        '/x/runs.jsonl',
      ]),
    ).toMatchObject({ guidanceFrom: SHA, temperature: 0.7, resultsLine: '/x/runs.jsonl' });
    expect(parseArgs(['--check', '--guidance-from', SHA])).toMatchObject({ guidanceFrom: SHA });
  });

  it('refuses a guidance commit that is not a full hash and a temperature outside 0 to 2', () => {
    for (const argv of [
      ['--check', '--guidance-from', 'main'],
      ['--check', '--guidance-from', 'abc123'],
      ['--check', '--guidance-from'],
      ['--check', '--temperature', '2.5'],
      ['--check', '--temperature', '-1'],
      ['--check', '--temperature', 'hot'],
      ['--check', '--results-line'],
    ]) {
      expect(() => parseArgs(argv), JSON.stringify(argv)).toThrow(/usage/);
    }
  });
});

describe('recordRun', () => {
  const rows = [
    {
      task: 't01-a-task',
      arm: 'guided',
      rep: 1,
      steps: 3,
      finished: true,
      commitMessage: 'SECRET',
      replies: ['SECRET'],
      hidden: true,
      suite: true,
      standards: true,
      scope: true,
      standardsReasons: [],
    },
  ];
  const options = {
    model: 'qwen3.5:9b',
    repeats: 1,
    temperature: 0.5,
    guidanceFrom: 'd'.repeat(40),
  };

  it('writes one line with the facts of the run when a file is asked for, and nothing otherwise', async () => {
    const written = [];
    const deps = {
      digest: async (o) => (written.push(['digest', o.model]), 'abc123def456'),
      harness: () => 'e'.repeat(40),
      append: (path, line) => written.push([path, line]),
      now: () => new Date('2026-11-23T10:00:00Z'),
    };
    await recordRun({ results: rows, options: { ...options, resultsLine: '/x/runs.jsonl' }, deps });
    expect(written[0]).toEqual(['digest', 'qwen3.5:9b']);
    const [path, line] = written[1];
    expect(path).toBe('/x/runs.jsonl');
    expect(line).toMatchObject({
      model: 'qwen3.5:9b',
      modelDigest: 'abc123def456',
      harnessSha: 'e'.repeat(40),
      guidanceSha: 'd'.repeat(40),
      temperature: 0.5,
      repeats: 1,
      date: '2026-11-23T10:00:00.000Z',
    });
    expect(JSON.stringify(line)).not.toContain('SECRET');
    written.length = 0;
    await recordRun({ results: rows, options, deps });
    expect(written).toEqual([]);
  });
});

describe('the working copy and the grader of a gate run', () => {
  const files = [{ path: 'scripts/standards-check.mjs', data: Buffer.from('trusted') }];
  it('are given the guidance commit and the trusted checker by runOne, and nothing extra by default', async () => {
    const seen = {};
    const common = {
      agent: async () => ({ steps: 1, finished: true, commitMessage: 'm' }),
      make: async (o) => ((seen.make = o), { dir: '/w', base: 'b', cleanup: async () => {} }),
      gradeRun: async (o) => (
        (seen.grade = o),
        { hidden: true, suite: true, standards: true, scope: true, files: [], committed: true }
      ),
    };
    await runOne(
      { task: task('t01-a-task'), arm: 'guided', rep: 1 },
      { ...common, guidanceFrom: 'd'.repeat(40), trustedFiles: files },
    );
    expect(seen.make.guidanceFrom).toBe('d'.repeat(40));
    expect(seen.grade.trustedFiles).toBe(files);
    await runOne({ task: task('t01-a-task'), arm: 'guided', rep: 1 }, common);
    expect(seen.make.guidanceFrom).toBeUndefined();
    expect(seen.grade.trustedFiles).toBeUndefined();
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
