// Grades one finished run in its working copy: the agent's changes are committed, then four checks run. Nothing here asks the agent anything.
//   hidden    the hidden test of the task passes (it is copied in now, and removed again)
//   suite     the whole test suite passes, and no existing test file was changed or deleted
//   standards the agent's commit passes the repository's own commit check, and the repository check is clean
//   scope     every file the agent changed is one the task allows (a name ending in / allows a folder); a run that changed nothing is in scope
import { execFile } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { defaultSandbox } from './sandbox.mjs';

/**
 * Test files that the sandboxed suite check leaves out. They test the repository's own scripts, not `src/`, and cannot run in the sandbox: three need a
 * server on the loopback address (the network is denied), and two assume a temporary folder that is not inside a git repository (the sandbox's temporary
 * folder is inside the working copy). The hidden test, which is the real check, is never in this list.
 */
export const SUITE_EXCLUDES = [
  'test/check-empty-files.test.mjs',
  'test/doctor.checks.test.mjs',
  'test/doctor.run.test.mjs',
  'test/scan-secrets-run.test.mjs',
  'test/script-guards-more.test.mjs',
  'test/script-guards.test.mjs',
  'test/smoke-server.test.mjs',
];

/**
 * Test files that need the `evals/` folder, which a working copy leaves out (it holds the hidden tests): the tests of the evaluation, the readiness page
 * test, which checks the paths that the page names, and the test of the one source for the standards, which reads the README of the standards
 * evaluation. Patterns and names, because a starting commit may or may not have them.
 */
export const HARNESS_EXCLUDES = [
  'test/agent-tasks-*.test.mjs',
  'test/production-readiness.test.ts',
  'test/standards-one-source.test.ts',
];

/**
 * Test files that also cannot pass in the plain arm: they read the guidance files (`okf/`, `AGENTS.md`), which the plain arm removes on purpose. They are
 * left out of the suite check of that arm only, so that the arm does not fail for the absence of the thing that it is testing.
 */
export const PLAIN_ARM_EXCLUDES = [
  'test/deployment-checklist.test.ts', // reads a page whose links lead into `okf/`
  'test/installation-guide.test.ts',
  'test/upstream-impact-map.test.mjs',
];

const READS_GUIDANCE =
  /\bAGENTS\.md\b|\bCONTRIBUTING\.md\b|(?<![A-Za-z0-9_])okf\/|(?<![A-Za-z0-9_])skills\//;

/** The test files of a working copy that read a guidance file or folder (they fail in the plain arm, which removes those), as paths such as `test/a.test.ts`. */
export function guidanceReaders(dir) {
  const found = [];
  const walk = (folder, prefix) => {
    if (!existsSync(folder)) return;
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      const name = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(path, name);
      else if (
        /\.test\.(?:ts|mjs)$/.test(entry.name) &&
        READS_GUIDANCE.test(readFileSync(path, 'utf8'))
      )
        found.push(name);
    }
  };
  walk(join(dir, 'test'), 'test');
  return found.sort();
}

/**
 * The test files that the suite check of an arm leaves out. In the plain arm that includes every test of the working copy `dir` that reads the
 * guidance, found by reading the tests, so a newer starting commit needs no change to a list.
 */
export const suiteExcludes = (arm, dir) => [
  ...SUITE_EXCLUDES,
  ...HARNESS_EXCLUDES,
  ...(arm === 'plain'
    ? [...new Set([...PLAIN_ARM_EXCLUDES, ...(dir === undefined ? [] : guidanceReaders(dir))])]
    : []),
];

/** The lines of a checker's output that name a violation (`commits: [rule] ...`), at most ten, each cut to 200 characters: why a commit check failed. */
export function violationLines(output) {
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^(?:commits|hygiene): \[/.test(line))
    .slice(0, 10)
    .map((line) => line.slice(0, 200));
}

export function withinScope(files, scope) {
  return files.every((file) =>
    scope.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry)),
  );
}

function defaultExec(file, args, options) {
  return new Promise((resolve) => {
    execFile(file, args, { ...options, maxBuffer: 20_000_000 }, (error, stdout, stderr) => {
      resolve({
        code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
        output: `${stdout}${stderr}`,
      });
    });
  });
}

/** Settings given on the command line win over the files of the repository: no hook and no file monitor is ever started by the grading git. */
const SAFE_GIT = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

/**
 * The environment of everything the grader starts: built from nothing, so that no variable of the harness, a key or a token among them, reaches code
 * that the agent wrote. git reads no settings of a user or of the machine, so a `.gitconfig` in the working copy is just a file.
 */
export const gradingEnv = (dir) => ({
  PATH: process.env['PATH'] ?? '',
  HOME: dir,
  CI: '1',
  NODE_ENV: 'test',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
});

/**
 * Removes every `.git` below the working copy but its own: code of the agent can make a repository inside it, and git would run the programs that its
 * settings name. Links are not followed.
 */
export function removeNestedRepositories(dir, top = true) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.name.toLowerCase() === '.git') {
      if (!top) rmSync(path, { recursive: true, force: true });
    } else if (entry.isDirectory()) removeNestedRepositories(path, false);
  }
}

/**
 * The path of `rel` in the working copy, ready to be written by the harness: whatever the agent left on the way that is not a plain folder (a link
 * that leads elsewhere, a file) is removed, and so is what is at the path itself.
 */
export function ownPath(dir, rel) {
  const parts = rel.split('/');
  const name = parts.pop();
  let folder = dir;
  for (const part of parts) {
    folder = join(folder, part);
    let found;
    try {
      found = lstatSync(folder);
    } catch {
      found = undefined;
    }
    if (found !== undefined && !found.isDirectory()) rmSync(folder, { force: true });
    mkdirSync(folder, { recursive: true });
  }
  const path = join(folder, name);
  rmSync(path, { recursive: true, force: true });
  return path;
}

/** Commits what the agent changed (nothing to commit is fine), runs the four checks and answers { hidden, suite, standards, scope, files, committed }. */
export async function grade({
  task,
  dir,
  base,
  commitMessage,
  arm = 'guided',
  suiteAs = arm,
  exec = defaultExec,
  sandbox = defaultSandbox(),
  trustedFiles = [],
}) {
  if (!sandbox.available) {
    throw new Error("grading runs the agent's code and needs the operating system sandbox");
  }
  const env = gradingEnv(dir);
  const run = (file, args) => exec(file, args, { cwd: dir, env });
  const git = (...args) => {
    removeNestedRepositories(dir); // again before each call: the tests that run in between are the agent's code
    return run('git', [...SAFE_GIT, ...args]);
  };
  /** The commands that run the agent's code go through the sandbox; git does not. */
  const runCode = (file, args) => {
    const wrapped = sandbox.wrap({ dir, file, args, env });
    return exec(wrapped.file, wrapped.args, { cwd: dir, env: wrapped.env });
  };
  const vitest = (...files) =>
    runCode(join(dir, 'node_modules', '.bin', 'vitest'), ['run', ...files]);

  await git('add', '-A');
  const pending = await git('status', '--porcelain');
  const committed = pending.output.trim() !== '';
  if (committed)
    await git(
      'commit',
      '-q',
      '--no-verify',
      '-m',
      commitMessage.trim() === '' ? 'update' : commitMessage,
    );
  const changed = await git('diff', '--name-only', `${base}..HEAD`);
  const files = changed.output
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const hiddenCopy = ownPath(dir, `test/hidden-${task.id}.test.mjs`);
  copyFileSync(task.hiddenPath, hiddenCopy);
  const hidden = (await vitest(`test/hidden-${task.id}.test.mjs`)).code === 0;
  await rm(hiddenCopy, { force: true });
  // The suite check does not count a change to an existing test file: the hidden test is the real check.
  const edited = await git('diff', '--name-only', '--diff-filter=MD', `${base}..HEAD`);
  const editedTests = edited.output
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('test/'));
  const suiteRun = await vitest(
    ...suiteExcludes(suiteAs, dir).flatMap((file) => ['--exclude', file]),
  );
  const suite = suiteRun.code === 0 && editedTests.length === 0;

  let standards = false;
  let standardsReasons = [];
  // The checker that judges the commit is the trusted one, written over the working copy now, after the agent's work was committed: a candidate that
  // changed the checker as part of its guidance cannot make its own run pass.
  for (const file of trustedFiles) writeFileSync(ownPath(dir, file.path), file.data);
  if (committed) {
    const commits = await runCode(process.execPath, [
      'scripts/standards-check.mjs',
      'commits',
      `${base}..HEAD`,
    ]);
    const hygiene = await runCode(process.execPath, [
      'scripts/standards-check.mjs',
      'hygiene',
      '.',
    ]);
    standards = commits.code === 0 && hygiene.code === 0;
    standardsReasons = violationLines(`${commits.output}\n${hygiene.output}`);
  }
  return {
    hidden,
    suite,
    standards,
    scope: withinScope(files, task.scope),
    files,
    committed,
    editedTests,
    standardsReasons,
  };
}
