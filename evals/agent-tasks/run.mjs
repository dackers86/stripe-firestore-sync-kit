// The agent task evaluation. Usage:
//   node evals/agent-tasks/run.mjs --check
//       No model. Proves the tasks and the grader: the reference agent must pass every check of every task and the null agent must fail every hidden test.
//   node evals/agent-tasks/run.mjs --agent local --model <name> --owner-approved-model-run [--arm both|guided|plain] [--tasks id,id] [--repeats N] [--time-limit-min N] [--out DIR]
//       Runs a local model (served by Ollama on this machine) on the tasks, with the guidance in the working copy (guided) and without it (plain), and
//       writes results.json and table.md into DIR (default: a folder under evals/agent-tasks/results/, which is not committed).
//       No model is started without --owner-approved-model-run, which the owner of the repository gives for a run.
//   --blocks (with --check or --agent) is a block study: the arms are guided, plain and one `minus-bNN` for each block of AGENTS.md (that block
//       removed in the working copy), and every arm leaves the same tests out of its suite check. `--arm` can then name one of these arms.
//   --tasks-dir DIR (with --check or --agent) uses the tasks in DIR, which must be outside the repository (a held-out set), instead of the ones here.
//   node evals/agent-tasks/run.mjs --summarise results.json
//       Prints the table of a saved run.
//   node evals/agent-tasks/run.mjs --verdict results.json[,more.json]
//       No model. Says which blocks of AGENTS.md the saved runs of a block study make candidates for removal, or why they give no list.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../../scripts/is-main.mjs';
import { nullAgent, reference } from './lib/agents.mjs';
import { ollamaChat, ollamaDigest, runAgent } from './lib/agent.mjs';
import { APPROVAL_FLAG, requireOwnerApproval } from './lib/approval.mjs';
import { grade } from './lib/grade.mjs';
import { blockOfArm, parseBlocks } from './lib/blocks.mjs';
import { defaultSandbox, noSandbox, sandboxAvailable } from './lib/sandbox.mjs';
import { formatTable } from './lib/report.mjs';
import { formatVerdict, verdict } from './lib/verdict.mjs';
import { loadTasks } from './lib/tasks.mjs';
import { createTools } from './lib/tools.mjs';
import { appendResultsLine, resultsLine } from './lib/results-line.mjs';
import { createWorkdir, readGuidance, readTrustedChecker } from './lib/workdir.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
const USAGE =
  'usage: run.mjs --check | --agent local --model <name> --owner-approved-model-run [--arm both|guided|plain] [--tasks id,id] [--repeats 1-5] [--time-limit-min 1-240] [--out DIR] [--tasks-dir DIR] [--guidance-from <commit>] [--temperature 0-2] [--results-line FILE] [--blocks [--arm minus-bNN]] | --summarise <results.json> | --verdict <results.json,..>';
const MAX_ERRORS_IN_A_ROW = 3;

/** A model run executes code that a model wrote, so it needs the operating system sandbox and is refused without it. */
export function requireSandbox(available = sandboxAvailable()) {
  if (!available) {
    throw new Error(
      'a model run needs the operating system sandbox (macOS sandbox-exec), which is not available here; refusing to run model-written code',
    );
  }
}

export { APPROVAL_FLAG, requireOwnerApproval };

/**
 * The folder of tasks to use: the ones of this repository by default, or a folder given with `--tasks-dir`. A given folder must be outside the
 * repository, because it holds a held-out set that is kept out of the tree so that nothing in the repository can have been written to fit it.
 */
export function resolveTasksDir(given, { repo = repoRoot, fallback = join(here, 'tasks') } = {}) {
  if (given === undefined) return fallback;
  let dir;
  try {
    dir = realpathSync(resolve(given));
  } catch {
    throw new Error('--tasks-dir: the folder does not exist');
  }
  // Both sides are resolved through links first, so a link from outside that leads into the repository is inside, and a link that leads out is outside.
  const root = realpathSync(resolve(repo));
  if (dir === root || dir.startsWith(root + sep)) {
    throw new Error('--tasks-dir must be a folder outside the repository');
  }
  return dir;
}

/** The options that take a value: the name, where the value goes and how it is read (undefined when it is not allowed). */
const VALUE_OPTIONS = {
  '--agent': ['agent', (v) => (v === 'local' ? v : undefined)],
  '--model': ['model', (v) => v],
  '--arm': [
    'arm',
    (v) => (['both', 'guided', 'plain'].includes(v) || blockOfArm(v) !== undefined ? v : undefined),
  ],
  '--tasks': ['tasks', (v) => v.split(',').filter(Boolean)],
  '--repeats': ['repeats', (v) => (/^[1-5]$/.test(v) ? Number(v) : undefined)],
  '--time-limit-min': [
    'limitMin',
    (v) => (/^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 240 ? Number(v) : undefined),
  ],
  '--out': ['out', (v) => v],
  '--tasks-dir': ['tasksDir', (v) => v],
  '--guidance-from': ['guidanceFrom', (v) => (/^[0-9a-f]{40}$/.test(v) ? v : undefined)],
  '--temperature': [
    'temperature',
    (v) => (/^(?:[01](?:\.\d{1,2})?|2(?:\.0{1,2})?)$/.test(v) ? Number(v) : undefined),
  ],
  '--results-line': ['resultsLine', (v) => v],
  '--summarise': ['summarise', (v) => v],
  '--verdict': ['verdict', (v) => v.split(',').filter(Boolean)],
};

export function parseArgs(argv) {
  const out = { arm: 'both', repeats: 1, limitMin: 90, temperature: 0 };
  const fail = () => {
    throw new Error(USAGE);
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--check') {
      out.check = true;
    } else if (a === '--blocks') {
      out.blocks = true;
    } else if (a === APPROVAL_FLAG) {
      out.approved = true;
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
  const modes = [out.check, out.agent, out.summarise, out.verdict].filter(Boolean).length;
  if (modes !== 1) fail();
  if (out.agent && !out.model) fail();
  if (blockOfArm(out.arm) !== undefined && !out.blocks) fail(); // such an arm only means something in a block study
  return out;
}

/**
 * The blocks of the AGENTS.md that a study removes one at a time: the one of the guidance commit, or of the starting commit of the tasks, which then
 * must all start from the same one.
 */
export async function studyBlocks({ tasks, guidanceFrom, repo = repoRoot, read = readGuidance }) {
  const commits =
    guidanceFrom === undefined ? [...new Set(tasks.map((t) => t.start))] : [guidanceFrom];
  if (commits.length !== 1) {
    throw new Error(
      'a block study needs one AGENTS.md: give --guidance-from, or tasks with one start',
    );
  }
  const [file] = await read({ repoRoot: repo, sha: commits[0], paths: ['AGENTS.md'] });
  const blocks = file === undefined ? [] : parseBlocks(file.data.toString('utf8'));
  if (blocks.length === 0) throw new Error('there is no AGENTS.md with blocks at that commit');
  return { commit: commits[0], blocks };
}

/** The arms of a run: those asked for, out of guided and plain, and in a block study one arm for each block too. */
export function armsFor({ arm, blocks }) {
  const all = ['guided', 'plain', ...(blocks ?? []).map((b) => `minus-${b.id}`)];
  if (arm === 'both') return all;
  if (!all.includes(arm)) throw new Error('there is no such arm: AGENTS.md has no such block');
  return [arm];
}

/** One run of one task in one arm: a fresh working copy, the agent, the grade, and the working copy removed again. */
export async function runOne(
  { task, arm, rep },
  {
    agent,
    repo = repoRoot,
    make = createWorkdir,
    gradeRun = grade,
    now = Date.now,
    guidanceFrom,
    trustedFiles,
    suiteAs,
  },
) {
  const work = await make({
    repoRoot: repo,
    start: task.start,
    patchPath: task.patchPath,
    arm,
    ...(guidanceFrom === undefined ? {} : { guidanceFrom }),
  });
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
      arm,
      ...(suiteAs === undefined ? {} : { suiteAs }),
      ...(trustedFiles === undefined ? {} : { trustedFiles }),
    });
    return {
      task: task.id,
      arm,
      rep,
      steps: done.steps,
      finished: done.finished,
      commitMessage: done.commitMessage,
      replies: done.replies ?? [],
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
const GATE_AGENTS = [
  ['null', nullAgent, 'guided'],
  ['reference', reference, 'guided'],
  ['reference-plain', reference, 'plain'], // the plain arm must be gradable too: the guidance is only gone, nothing else
];

export async function check({
  tasks,
  repo = repoRoot,
  make = createWorkdir,
  gradeRun = grade,
  agents = GATE_AGENTS,
  log = () => {},
  guidanceFrom,
  trustedFiles,
  suiteAs,
}) {
  const problems = [];
  for (const task of tasks) {
    for (const [name, agent, arm = 'guided'] of agents) {
      const work = await make({
        repoRoot: repo,
        start: task.start,
        patchPath: task.patchPath,
        arm,
        ...(guidanceFrom === undefined ? {} : { guidanceFrom }),
      });
      try {
        const done = await agent(task, { dir: work.dir });
        const g = await gradeRun({
          task,
          dir: work.dir,
          base: work.base,
          commitMessage: done.commitMessage,
          arm,
          ...(suiteAs === undefined ? {} : { suiteAs }),
          ...(trustedFiles === undefined ? {} : { trustedFiles }),
        });
        if (name === 'null' && g.hidden)
          problems.push(`${task.id}: the hidden test passes without any fix`);
        if (name.startsWith('reference')) {
          for (const key of ['hidden', 'suite', 'standards', 'scope'])
            if (!g[key]) {
              problems.push(
                `${task.id}: the reference fix fails the ${key} check${arm === 'guided' ? '' : ` in the ${arm} arm`}`,
              );
            }
        }
        log(
          `${task.id} ${name}: hidden ${String(g.hidden)}, suite ${String(g.suite)}, standards ${String(g.standards)}, scope ${String(g.scope)}`,
        );
      } finally {
        await work.cleanup();
      }
    }
  }
  return problems;
}

/** The offline gate of a block study: the null agent once, and the reference agent in every arm of the study. */
export const studyAgents = (arms) => [
  ['null', nullAgent, 'guided'],
  ...arms.map((arm) => [arm === 'guided' ? 'reference' : `reference-${arm}`, reference, arm]),
];

/** The commit of the harness: the checkout that this script runs from. */
function harnessCommit() {
  return execFileSync('git', ['-C', repoRoot, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
}

/** What a saved run says about itself, so that runs are only ever counted together when their settings are the same. */
export function runFacts({ options, tasks, arms, study, harness, digest = 'unknown' }) {
  return {
    model: options.model,
    modelDigest: digest, // the same name can later stand for another model
    repeats: options.repeats,
    temperature: options.temperature,
    tasks: tasks.map((t) => t.id),
    arms,
    harnessSha: harness,
    guidanceSha: options.guidanceFrom ?? null,
    ...(study === undefined
      ? {}
      : { study: { kind: 'blocks', commit: study.commit, blocks: study.blocks } }),
  };
}

/** Appends the line for a finished model run to the file asked for with `--results-line`; does nothing without one. Counts only, never a reply. */
export async function recordRun({
  results,
  options,
  deps = {
    digest: ollamaDigest,
    harness: harnessCommit,
    append: appendResultsLine,
    now: () => new Date(),
  },
}) {
  if (options.resultsLine === undefined) return undefined;
  const line = resultsLine({
    results,
    model: options.model,
    modelDigest: await deps.digest({ model: options.model }),
    harnessSha: deps.harness(),
    guidanceSha: options.guidanceFrom ?? null,
    temperature: options.temperature,
    repeats: options.repeats,
    date: deps.now().toISOString(),
  });
  deps.append(options.resultsLine, line);
  return line;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  if (options.agent) {
    try {
      requireOwnerApproval(options); // before anything is read, made or contacted
    } catch (error) {
      console.error(error.message);
      return 2;
    }
  }
  if (options.summarise) {
    console.log(formatTable(JSON.parse(readFileSync(options.summarise, 'utf8')).results));
    return 0;
  }
  if (options.verdict) {
    try {
      const files = options.verdict.map((path) => JSON.parse(readFileSync(path, 'utf8')));
      const tasks = loadTasks(resolveTasksDir(options.tasksDir)).map((t) => t.id);
      console.log(formatVerdict(verdict({ files, tasks })));
      return 0;
    } catch (error) {
      console.error(error.message);
      return 2;
    }
  }
  let all;
  try {
    all = loadTasks(resolveTasksDir(options.tasksDir));
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const tasks = options.tasks ? all.filter((t) => options.tasks.includes(t.id)) : all;
  if (tasks.length === 0) {
    console.error('no such task');
    return 2;
  }
  let study;
  let arms;
  try {
    if (options.blocks)
      study = await studyBlocks({ tasks: all, guidanceFrom: options.guidanceFrom });
    arms = armsFor({ arm: options.arm, blocks: study?.blocks });
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  // in a block study every arm is graded alike, so that removing text cannot fail a test by itself
  const graded = study === undefined ? {} : { suiteAs: 'plain' };
  if (options.check) {
    // The reference fixes are this repository's own code, so the check also runs where there is no sandbox; with one, it uses it.
    const sandbox = sandboxAvailable() ? defaultSandbox() : noSandbox;
    const problems = await check({
      tasks,
      gradeRun: (job) => grade({ ...job, sandbox }),
      log: console.log,
      ...graded,
      ...(study === undefined ? {} : { agents: studyAgents(arms) }),
      ...(options.guidanceFrom === undefined
        ? {}
        : { guidanceFrom: options.guidanceFrom, trustedFiles: readTrustedChecker(repoRoot) }),
    });
    for (const p of problems) console.log(`PROBLEM ${p}`);
    console.log(
      problems.length === 0
        ? `task gate: PASS (${String(tasks.length)} tasks)`
        : `task gate: FAIL (${String(problems.length)} problems)`,
    );
    return problems.length === 0 ? 0 : 1;
  }
  try {
    requireSandbox();
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const chat = ollamaChat({ model: options.model, temperature: options.temperature });
  const agent = ({ task, arm, dir }) => runAgent({ task, arm, tools: createTools({ dir }), chat });
  const { results, stopped } = await runEvaluation({
    tasks,
    arms,
    repeats: options.repeats,
    limitMs: options.limitMin * 60_000,
    run: (job) =>
      runOne(job, {
        agent,
        ...graded,
        ...(options.guidanceFrom === undefined
          ? {}
          : { guidanceFrom: options.guidanceFrom, trustedFiles: readTrustedChecker(repoRoot) }),
      }),
    log: console.log,
  });
  const out =
    options.out ??
    join(
      here,
      'results',
      `${options.model.replace(/[^A-Za-z0-9._-]/g, '-')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}`,
    );
  const digest = await ollamaDigest({ model: options.model });
  mkdirSync(out, { recursive: true });
  const table = formatTable(results);
  writeFileSync(
    join(out, 'results.json'),
    `${JSON.stringify({ ...runFacts({ options, tasks, arms, study, harness: harnessCommit(), digest }), stopped: stopped ?? null, results }, null, 2)}\n`,
  );
  writeFileSync(join(out, 'table.md'), `${table}\n`);
  try {
    await recordRun({ results, options });
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  console.log(
    `\n${table}\n\n${String(results.length)} run(s) finished${stopped ? `; stopped early: ${stopped}` : ''}. Saved in ${out}`,
  );
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
