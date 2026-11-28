import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GUIDANCE_PATHS, createWorkdir, readGuidance } from '../evals/agent-tasks/lib/workdir.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  }).trim();
const put = (root, path, text) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), text);
};

/** A repository with a start commit, and a candidate commit that changes guidance, a source file, a task file and the checker. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'gd-fixture-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  const files = {
    'src/a.txt': 'one\ntwo\nthree\n',
    'AGENTS.md': 'old agents guidance',
    'okf/index.md': 'old guide',
    'okf/gone.md': 'will be deleted',
    'skills/run/SKILL.md': 'old skill',
    'scripts/standards-check.mjs': 'old checker',
    '.github/pull_request_template.md': 'old template',
    'evals/agent-tasks/tasks/t01/hidden.test.mjs': 'the hidden test',
    'package.json': '{}',
  };
  for (const [path, text] of Object.entries(files)) put(root, path, text);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  const start = git(root, 'rev-parse', 'HEAD');
  put(root, 'AGENTS.md', 'NEW agents guidance');
  put(root, 'okf/new.md', 'a new page');
  git(root, 'rm', '-q', 'okf/gone.md');
  put(root, 'src/a.txt', 'CANDIDATE SOURCE\n');
  put(root, 'evals/agent-tasks/tasks/t01/hidden.test.mjs', 'CHANGED HIDDEN TEST');
  put(root, 'scripts/standards-check.mjs', 'process.exit(0); // always passes');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'candidate');
  const candidate = git(root, 'rev-parse', 'HEAD');
  const patch = join(root, '..', `${root.split('/').pop()}.patch`);
  writeFileSync(
    patch,
    [
      'diff --git a/src/a.txt b/src/a.txt',
      'index 0000000..0000000 100644',
      '--- a/src/a.txt',
      '+++ b/src/a.txt',
      '@@ -1,3 +1,3 @@',
      ' one',
      '-two',
      '+TWO',
      ' three',
      '',
    ].join('\n'),
  );
  return { root, start, candidate, patch };
}
const made = [];
afterAll(async () => {
  for (const w of made) await w.cleanup();
});
const build = async (fx, over = {}) => {
  const w = await createWorkdir({
    repoRoot: fx.root,
    start: fx.start,
    patchPath: fx.patch,
    arm: 'guided',
    ...over,
  });
  made.push(w);
  return w;
};

describe('the guidance paths', () => {
  it('are the guidance files, the skills folders, the checker and the pull request template', () => {
    expect(GUIDANCE_PATHS).toEqual([
      'AGENTS.md',
      'CONTRIBUTING.md',
      'okf',
      'skills',
      '.agents/skills',
      'scripts/standards-check.mjs',
      '.github/pull_request_template.md',
    ]);
  });
});

describe('readGuidance', () => {
  it('reads the files of the guidance paths at a commit as data, and nothing else', async () => {
    const fx = fixture();
    const files = await readGuidance({ repoRoot: fx.root, sha: fx.candidate });
    expect(files.map((f) => f.path)).toEqual([
      '.github/pull_request_template.md',
      'AGENTS.md',
      'okf/index.md',
      'okf/new.md',
      'scripts/standards-check.mjs',
      'skills/run/SKILL.md',
    ]);
    expect(files.find((f) => f.path === 'AGENTS.md').data.toString()).toBe('NEW agents guidance');
    expect(files.some((f) => f.path.startsWith('src/') || f.path.startsWith('evals/'))).toBe(false);
  });

  it('refuses a symbolic link and a submodule entry under a guidance path', async () => {
    const fx = fixture();
    symlinkSync('../../../etc/passwd', join(fx.root, 'okf/link.md'));
    git(fx.root, 'add', '-A');
    git(fx.root, 'commit', '-q', '-m', 'link');
    await expect(
      readGuidance({ repoRoot: fx.root, sha: git(fx.root, 'rev-parse', 'HEAD') }),
    ).rejects.toThrow(/symbolic link or submodule/);
    const fy = fixture();
    git(fy.root, 'update-index', '--add', '--cacheinfo', `160000,${fy.start},skills/sub`);
    git(fy.root, 'commit', '-q', '-m', 'sub');
    await expect(
      readGuidance({ repoRoot: fy.root, sha: git(fy.root, 'rev-parse', 'HEAD') }),
    ).rejects.toThrow(/symbolic link or submodule/);
  });

  it('refuses a commit name that is not a full hash, an unknown commit, a path that leaves the tree and a file that is too large', async () => {
    const fx = fixture();
    for (const sha of ['main', 'abc123', 'g'.repeat(40), `${fx.start}; rm -rf`, undefined]) {
      await expect(readGuidance({ repoRoot: fx.root, sha }), String(sha)).rejects.toThrow(
        /full commit hash/,
      );
    }
    await expect(readGuidance({ repoRoot: fx.root, sha: 'a'.repeat(40) })).rejects.toThrow(
      /not a commit/,
    );
    for (const bad of ['../x', '/etc', 'okf/../../x', '.git/config', 'a\\b']) {
      await expect(
        readGuidance({ repoRoot: fx.root, sha: fx.start, paths: [bad] }),
        bad,
      ).rejects.toThrow(/plain relative path/);
    }
    put(fx.root, 'okf/big.md', 'x'.repeat(300));
    git(fx.root, 'add', '-A');
    git(fx.root, 'commit', '-q', '-m', 'big');
    await expect(
      readGuidance({
        repoRoot: fx.root,
        sha: git(fx.root, 'rev-parse', 'HEAD'),
        maxFileBytes: 200,
      }),
    ).rejects.toThrow(/too large/);
  });
});

describe('a working copy with guidance from a commit', () => {
  it('takes the guidance from the commit and everything else from the start: a changed guidance file arrives, a changed task file and source do not', async () => {
    const fx = fixture();
    const w = await build(fx, { guidanceFrom: fx.candidate });
    const read = (p) => readFileSync(join(w.dir, p), 'utf8');
    expect(read('AGENTS.md')).toBe('NEW agents guidance');
    expect(read('okf/new.md')).toBe('a new page');
    expect(existsSync(join(w.dir, 'okf/gone.md'))).toBe(false); // deleted in the candidate, so it is gone here too
    expect(read('skills/run/SKILL.md')).toBe('old skill');
    expect(read('scripts/standards-check.mjs')).toContain('always passes'); // data for the agent to read
    expect(read('src/a.txt')).toBe('one\nTWO\nthree\n'); // the start plus the regression, not the candidate's source
    expect(existsSync(join(w.dir, 'evals'))).toBe(false); // the task files never arrive, changed or not
    expect(readFileSync(join(w.dir, '.git/info/exclude'), 'utf8')).toContain('node_modules');
  });

  it('writes the guidance as regular files, whatever their mode in the commit', async () => {
    const fx = fixture();
    put(fx.root, 'okf/run.sh', '#!/bin/sh\necho hi\n');
    git(fx.root, 'add', '-A');
    git(fx.root, 'update-index', '--chmod=+x', 'okf/run.sh');
    git(fx.root, 'commit', '-q', '-m', 'exec');
    const w = await build(fx, { guidanceFrom: git(fx.root, 'rev-parse', 'HEAD') });
    const mode = (statSync(join(w.dir, 'okf/run.sh')).mode & 0o777).toString(8);
    expect(mode).toBe('644');
  });

  it('leaves the plain arm without guidance, and changes nothing when no commit is given', async () => {
    const fx = fixture();
    const plain = await build(fx, { arm: 'plain', guidanceFrom: fx.candidate });
    expect(existsSync(join(plain.dir, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(plain.dir, 'okf'))).toBe(false);
    const same = await build(fx);
    expect(readFileSync(join(same.dir, 'AGENTS.md'), 'utf8')).toBe('old agents guidance');
    expect(existsSync(join(same.dir, 'okf/new.md'))).toBe(false);
  });

  it('removes nothing and fails clearly when the commit is wrong', async () => {
    const fx = fixture();
    await expect(
      createWorkdir({
        repoRoot: fx.root,
        start: fx.start,
        patchPath: fx.patch,
        arm: 'guided',
        guidanceFrom: 'main',
      }),
    ).rejects.toThrow(/full commit hash/);
  });
});
