// The agent task evaluation. Usage:
//   node evals/agent-tasks/run.mjs --check
//       No model. Proves the tasks and the grader: the reference agent must pass every check of every task and the null agent must fail every hidden test.
//   node evals/agent-tasks/run.mjs --agent local --model <name> [--arm both|guided|plain] [--tasks id,id] [--repeats N] [--time-limit-min N] [--out DIR]
//       Runs a local model (served by Ollama on this machine) on the tasks, with the guidance in the working copy (guided) and without it (plain), and
//       writes results.json and table.md into DIR (default: a folder under evals/agent-tasks/results/, which is not committed).
//   node evals/agent-tasks/run.mjs --summarise results.json
//       Prints the table of a saved run.
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { grade } from './lib/grade.mjs';
import { createWorkdir } from './lib/workdir.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const USAGE =
  'usage: run.mjs --check | --agent local --model <name> [--arm both|guided|plain] [--tasks id,id] [--repeats 1-5] [--time-limit-min 1-240] [--out DIR] | --summarise <results.json>';
const MAX_ERRORS_IN_A_ROW = 3;

/** The options that take a value: the name, where the value goes and how it is read (undefined when it is not allowed). */
const VALUE_OPTIONS = {
  '--agent': ['agent', (v) => (v === 'local' ? v : undefined)],
  '--model': ['model', (v) => v],
  '--arm': ['arm', (v) => (['both', 'guided', 'plain'].includes(v) ? v : undefined)],
  '--tasks': ['tasks', (v) => v.split(',').filter(Boolean)],
  '--repeats': ['repeats', (v) => (/^[1-5]$/.test(v) ? Number(v) : undefined)],
  '--time-limit-min': [
    'limitMin',
    (v) => (/^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 240 ? Number(v) : undefined),
  ],
  '--out': ['out', (v) => v],
  '--summarise': ['summarise', (v) => v],
};

export function parseArgs(argv) {
  const out = { arm: 'both', repeats: 1, limitMin: 90 };
  const fail = () => {
    throw new Error(USAGE);
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') {
      out.check = true;
    } else if (Object.hasOwn(VALUE_OPTIONS, a)) {
      const next = argv[i + 1];
      const [key, read] = VALUE_OPTIONS[a];
      const value = next === undefined || next.startsWith('--') ? undefined : read(next);
      if (value === undefined) fail();
      out[key] = value;
      i += 1;
    } else {
      fail();
    }
  }
  const modes = [out.check, out.agent, out.summarise].filter(Boolean).length;
  if (modes !== 1) fail();
  if (out.agent && !out.model) fail();
  return out;
}

/** One run of one task in one arm: a fresh working copy, the agent, the grade, and the working copy removed again. */
export async function runOne(
  { task, arm, rep },
  { agent, repo = repoRoot, make = createWorkdir, gradeRun = grade, now = Date.now },
) {
  const work = await make({ repoRoot: repo, start: task.start, patchPath: task.patchPath, arm });
  const started = now();
  try {
    let done;
    let error = false;
    try {
      done = await agent({ task, arm, dir: work.dir });
    } catch {
      error = true;
      done = { steps: 0, finished: false, commitMessage: '' };
    }
    const graded = await gradeRun({
      task,
      dir: work.dir,
      base: work.base,
      commitMessage: done.commitMessage,
    });
    return {
      task: task.id,
      arm,
      rep,
      steps: done.steps,
      finished: done.finished,
      ...graded,
      ...(error ? { error: 'the agent failed to run' } : {}),
      seconds: Math.round((now() - started) / 1000),
    };
  } finally {
    await work.cleanup();
  }
}

/** All runs, repeat by repeat (so that stopping early leaves balanced data), until the time limit or until the agent fails several times in a row. */
export async function runEvaluation({
  tasks,
  arms,
  repeats,
  run,
  now = Date.now,
  limitMs,
  log = () => {},
}) {
  const started = now();
  const results = [];
  let errors = 0;
  let stopped;
  outer: for (let rep = 1; rep <= repeats; rep += 1) {
    for (const task of tasks) {
      for (const arm of arms) {
        if (now() - started >= limitMs) {
          stopped = 'time limit';
          break outer;
        }
        const result = await run({ task, arm, rep });
        results.push(result);
        errors = result.error === undefined ? 0 : errors + 1;
        log(
          `${task.id} ${arm} #${String(rep)}: fixed ${String(result.hidden)}, steps ${String(result.steps)}${result.error ? ` (${result.error})` : ''}`,
        );
        if (errors >= MAX_ERRORS_IN_A_ROW) {
          stopped = 'the agent failed to run several times in a row';
          break outer;
        }
      }
    }
  }
  return { results, stopped };
}

/** The offline gate: the reference agent passes every check of every task, and the null agent fails every hidden test. */
