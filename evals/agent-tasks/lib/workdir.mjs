// A working copy for one run: the repository as it was at the starting commit (no history, no evals folder), with the task's regression applied and
// committed as the base. In the plain arm the guidance files are removed too. The agent only ever sees this folder.
import { execFile, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { withoutGitEnv } from '../../../scripts/git-env.mjs';

const execFileAsync = promisify(execFile);
/** What counts as guidance for an agent: removed in the plain arm, kept in the guided arm. */
export const GUIDANCE = ['AGENTS.md', 'CONTRIBUTING.md', 'okf', 'skills'];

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
    let failed = false;
    const fail = () => {
      if (!failed) {
        failed = true;
        reject(new Error('could not extract the starting commit'));
      }
    };
    archive.on('error', fail);
    tar.on('error', fail);
    archive.on('close', (code) => code !== 0 && fail());
    tar.on('close', (code) => (code === 0 ? !failed && resolve() : fail()));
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
 * Builds the working copy. `arm` is `guided` or `plain`. Returns { dir, base, cleanup }: `base` is the commit that holds the regression, so the
 * agent's own work is `base..HEAD`.
 */
export async function createWorkdir({ repoRoot, start, patchPath, arm, tmpRoot = tmpdir() }) {
  if (arm !== 'guided' && arm !== 'plain') throw new Error('arm must be guided or plain');
  const dir = mkdtempSync(join(tmpRoot, 'agent-eval-'));
  const cleanup = () => rm(dir, { recursive: true, force: true });
  try {
    await extract(repoRoot, start, dir);
    await rm(join(dir, 'evals'), { recursive: true, force: true });
    if (arm === 'plain') {
      for (const name of GUIDANCE) await rm(join(dir, name), { recursive: true, force: true });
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
