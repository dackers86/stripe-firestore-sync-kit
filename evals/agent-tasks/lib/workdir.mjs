// A working copy for one run: the repository as it was at the starting commit (no history, no evals folder), with the task's regression applied and
// committed as the base. In the plain arm the guidance files are removed too. The agent only ever sees this folder.
import { execFile, spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { withoutGitEnv } from '../../../scripts/git-env.mjs';
import { blockOfArm, removeBlock } from './blocks.mjs';

const execFileAsync = promisify(execFile);
/** What counts as guidance for an agent: removed in the plain arm, kept in the guided arm. */
export const GUIDANCE = [
  'AGENTS.md',
  'CONTRIBUTING.md',
  'okf',
  'skills',
  '.agents/skills',
  '.claude/skills',
];

/**
 * The paths that a candidate commit may supply as guidance: the guidance files and skill folders, and the checker and pull request template that the
 * guidance names. Only files at these paths are ever taken from a candidate; the harness, the tasks and the grader are never among them.
 */
// `.claude/skills` holds only symbolic links to `.agents/skills`; a link under a guidance path is refused when the guidance is read, so the links are removed
// with the other guidance (plain arm) but are not read from a commit: the real files are read from `.agents/skills`.
export const GUIDANCE_PATHS = [
  ...GUIDANCE.filter((path) => path !== '.claude/skills'),
  'scripts/standards-check.mjs',
  '.github/pull_request_template.md',
];

/** The files of the standards checker. Grading uses these, from the trusted checkout, never the copy in a working copy that a candidate may have changed. */
export const TRUSTED_CHECKER_PATHS = [
  'scripts/git-env.mjs',
  'scripts/is-main.mjs',
  'scripts/standards-check.mjs',
];

/** The files of the checker as they are in the trusted checkout `repoRoot`: [{ path, data }]. */
export function readTrustedChecker(repoRoot) {
  return TRUSTED_CHECKER_PATHS.map((path) => ({ path, data: readFileSync(join(repoRoot, path)) }));
}

const FULL_SHA = /^[0-9a-f]{40}$/;
const PLAIN_PATH = /^(?!\.git(?:\/|$))(?:(?!\.\.?(?:\/|$))[A-Za-z0-9._-]+(?:\/|$))+$/;
const MAX_FILE_BYTES = 1_000_000;
const MAX_TOTAL_BYTES = 8_000_000;

function gitBuffer(cwd, args) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, env: withoutGitEnv(process.env), maxBuffer: 20_000_000, encoding: 'buffer' },
      (error, stdout) => (error ? reject(new Error('git failed')) : resolve(stdout)),
    );
  });
}

/** Throws unless `sha` is a full commit hash of a commit in the repository. */
export async function assertCommit(repoRoot, sha) {
  if (typeof sha !== 'string' || !FULL_SHA.test(sha)) {
    throw new Error('the guidance commit must be a full commit hash of 40 hex characters');
  }
  try {
    await gitBuffer(repoRoot, ['cat-file', '-e', `${sha}^{commit}`]);
  } catch {
    throw new Error('the guidance commit is not a commit of this repository');
  }
}

/**
 * The files at the guidance paths of a commit, as data: `git ls-tree` and `git cat-file`, so nothing is checked out and no hook, filter or submodule
 * runs. A symbolic link or a submodule entry under a guidance path is refused, a path must be a plain relative path, and a file or the total has a size
 * limit. Answers [{ path, data }] sorted by path; a path that the commit does not have is skipped.
 */
export async function readGuidance({
  repoRoot,
  sha,
  paths = GUIDANCE_PATHS,
  maxFileBytes = MAX_FILE_BYTES,
  maxTotalBytes = MAX_TOTAL_BYTES,
}) {
  await assertCommit(repoRoot, sha);
  for (const path of paths) {
    if (!PLAIN_PATH.test(path)) throw new Error('a guidance path must be a plain relative path');
  }
  const listing = (
    await gitBuffer(repoRoot, ['ls-tree', '-r', '-z', '--full-tree', sha, '--', ...paths])
  ).toString('utf8');
  const found = [];
  let total = 0;
  for (const entry of listing.split('\0').filter(Boolean)) {
    const match = /^(\d{6}) (\w+) ([0-9a-f]{40})\t(.+)$/s.exec(entry);
    if (!match) throw new Error('unexpected tree entry');
    const [, mode, type, object, path] = match;
    if (mode === '120000' || mode === '160000' || type !== 'blob') {
      throw new Error(`a symbolic link or submodule entry under a guidance path: ${path}`);
    }
    if (!PLAIN_PATH.test(path)) throw new Error('a guidance file has a path that is not plain');
    const size = Number((await gitBuffer(repoRoot, ['cat-file', '-s', object])).toString());
    if (size > maxFileBytes) throw new Error(`a guidance file is too large: ${path}`);
    total += size;
    if (total > maxTotalBytes) throw new Error('the guidance files are too large together');
    found.push({ path, data: await gitBuffer(repoRoot, ['cat-file', 'blob', object]) });
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

async function git(cwd, args) {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: withoutGitEnv(process.env),
    maxBuffer: 20_000_000,
  });
  return stdout.trim();
}

/** Extracts the tree of a commit into a folder: `git archive` into `tar`, so no history and no `.git` come along. */
function extract(repoRoot, start, dir) {
  return new Promise((resolve, reject) => {
    const archive = spawn('git', ['-C', repoRoot, 'archive', '--format=tar', start], {
      env: withoutGitEnv(process.env),
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const tar = spawn('tar', ['-x', '-C', dir], { stdio: ['pipe', 'ignore', 'ignore'] });
    archive.stdout.pipe(tar.stdin);
    // Both processes must have ended, and both well: tar ends as soon as the archive closes its output, which can be before the archive reports that it failed.
    const codes = {};
    const fail = () => reject(new Error('could not extract the starting commit'));
    const finish = (name, code) => {
      codes[name] = code;
      if (codes.archive === undefined || codes.tar === undefined) return;
      if (codes.archive === 0 && codes.tar === 0) resolve();
      else fail();
    };
    archive.on('error', fail);
    tar.on('error', fail);
    archive.on('close', (code) => finish('archive', code));
    tar.on('close', (code) => finish('tar', code));
  });
}

/**
 * A `node_modules` folder of its own whose entries are links to the packages of the repository: the tools that run in the working copy write their
 * caches next to the packages (vite compiles its config into `node_modules/.vite-temp`), and that must land in the working copy, not in the shared install.
 */
export function linkModules(from, to) {
  mkdirSync(to);
  for (const name of readdirSync(from)) {
    if (name.startsWith('.') && name !== '.bin') continue; // caches and bookkeeping of the repository stay out; the working copy makes its own
    symlinkSync(join(from, name), join(to, name));
  }
}

/**
 * Builds the working copy. `arm` is `guided`, `plain`, or `minus-bNN`: guided with one block of AGENTS.md removed in this copy. Returns { dir, base, cleanup }: `base` is the commit that holds the regression, so the
 * agent's own work is `base..HEAD`.
 */
export async function createWorkdir({
  repoRoot,
  start,
  patchPath,
  arm,
  tmpRoot = tmpdir(),
  guidanceFrom,
}) {
  const without = blockOfArm(arm);
  if (arm !== 'guided' && arm !== 'plain' && without === undefined)
    throw new Error('arm must be guided, plain or minus-bNN');
  const candidate =
    guidanceFrom === undefined || arm === 'plain'
      ? undefined
      : await readGuidance({ repoRoot, sha: guidanceFrom });
  if (guidanceFrom !== undefined) await assertCommit(repoRoot, guidanceFrom);
  const dir = mkdtempSync(join(tmpRoot, 'agent-eval-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    await extract(repoRoot, start, dir);
    await rm(join(dir, 'evals'), { recursive: true, force: true });
    if (arm === 'plain') {
      for (const name of GUIDANCE) await rm(join(dir, name), { recursive: true, force: true });
    }
    if (candidate !== undefined) {
      // the guidance of the candidate replaces the guidance of the start, file for file: what the candidate removed is gone here too
      for (const path of GUIDANCE_PATHS)
        await rm(join(dir, path), { recursive: true, force: true });
      for (const file of candidate) {
        mkdirSync(dirname(join(dir, file.path)), { recursive: true });
        writeFileSync(join(dir, file.path), file.data, { mode: 0o644 });
      }
    }
    if (without !== undefined) {
      const file = join(dir, 'AGENTS.md');
      if (!lstatSync(file).isFile()) throw new Error('AGENTS.md must be a plain file');
      writeFileSync(file, removeBlock(readFileSync(file, 'utf8'), without));
    }
    await git(dir, ['init', '-q']);
    await git(dir, ['config', 'user.name', 'eval agent']);
    await git(dir, ['config', 'user.email', 'eval@example.invalid']);
    await git(dir, ['apply', patchPath]);
    const modules = join(repoRoot, 'node_modules');
    if (existsSync(modules)) linkModules(modules, join(dir, 'node_modules'));
    writeFileSync(join(dir, '.git', 'info', 'exclude'), 'node_modules\n');
    await git(dir, ['add', '-A']);
    await git(dir, ['commit', '-q', '-m', 'base', '--no-verify']);
    return { dir, base: await git(dir, ['rev-parse', 'HEAD']), cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
