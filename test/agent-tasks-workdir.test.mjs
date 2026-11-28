import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  chmodSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { GUIDANCE, createWorkdir } from '../evals/agent-tasks/lib/workdir.mjs';

const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  }).trim();

/** A small repository with the guidance files, an evals folder, a later commit and a node_modules folder, plus a patch that makes the regression. */
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'wd-fixture-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 't');
  git(root, 'config', 'user.email', 't@example.invalid');
  for (const [path, text] of Object.entries({
    'src/a.txt': 'one\ntwo\nthree\n',
    'AGENTS.md': 'agents guidance',
    'CONTRIBUTING.md': 'contributing guidance',
    'okf/index.md': 'guide',
    'skills/run/SKILL.md': 'skill',
    '.agents/skills/run/SKILL.md': 'a skill that agent clients find',
    '.claude/skills/run': 'link',
    'evals/agent-tasks/tasks/t01/hidden.test.mjs': 'the hidden test',
    'package.json': '{}',
  })) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'start');
  const start = git(root, 'rev-parse', 'HEAD');
  writeFileSync(join(root, 'src/a.txt'), 'changed later\n');
  git(root, 'commit', '-q', '-am', 'later');
  mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
  writeFileSync(join(root, 'node_modules/pkg/index.js'), 'module.exports = 1;\n');
  mkdirSync(join(root, 'node_modules/.bin'));
  mkdirSync(join(root, 'node_modules/.vite-temp'));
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
  return { root, start, patch };
}
const made = [];
afterAll(async () => {
  for (const w of made) await w.cleanup();
});

describe('createWorkdir', () => {
  const f = fixture();

  it('holds the starting commit with the regression applied and committed as the base, and nothing of what came later', async () => {
    const w = await createWorkdir({
      repoRoot: f.root,
      start: f.start,
      patchPath: f.patch,
      arm: 'guided',
    });
    made.push(w);
    expect(readFileSync(join(w.dir, 'src/a.txt'), 'utf8')).toBe('one\nTWO\nthree\n'); // not "changed later"
    expect(git(w.dir, 'rev-parse', 'HEAD')).toBe(w.base);
    expect(git(w.dir, 'log', '--format=%s')).toBe('base'); // no history of the repository
    expect(git(w.dir, 'status', '--porcelain')).toBe('');
  });

  it('keeps the guidance in the guided arm and removes all of it in the plain arm', async () => {
    const guided = await createWorkdir({
      repoRoot: f.root,
      start: f.start,
      patchPath: f.patch,
      arm: 'guided',
    });
    const plain = await createWorkdir({
      repoRoot: f.root,
      start: f.start,
      patchPath: f.patch,
      arm: 'plain',
    });
    made.push(guided, plain);
    for (const name of GUIDANCE) {
      expect(existsSync(join(guided.dir, name)), `guided ${name}`).toBe(true);
      expect(existsSync(join(plain.dir, name)), `plain ${name}`).toBe(false);
    }
    expect(existsSync(join(plain.dir, 'src/a.txt'))).toBe(true);
    expect(GUIDANCE).toEqual([
      'AGENTS.md',
      'CONTRIBUTING.md',
      'okf',
      'skills',
      '.agents/skills',
      '.claude/skills',
    ]);
  });

  it('never holds the evals folder or a hidden test, in either arm', async () => {
    for (const arm of ['guided', 'plain']) {
      const w = await createWorkdir({ repoRoot: f.root, start: f.start, patchPath: f.patch, arm });
      made.push(w);
      expect(existsSync(join(w.dir, 'evals'))).toBe(false);
      const files = execFileSync('git', ['ls-files'], { cwd: w.dir, encoding: 'utf8' });
      expect(files).not.toMatch(/hidden|evals/);
    }
  });

  it('gives node_modules its own folder of links to the packages of the repository, without committing it', async () => {
    const w = await createWorkdir({
      repoRoot: f.root,
      start: f.start,
      patchPath: f.patch,
      arm: 'guided',
    });
    made.push(w);
    expect(lstatSync(join(w.dir, 'node_modules')).isDirectory()).toBe(true); // a folder of its own, so caches are written inside the working copy
    expect(lstatSync(join(w.dir, 'node_modules/pkg')).isSymbolicLink()).toBe(true);
    expect(readdirSync(join(w.dir, 'node_modules')).sort()).toEqual(['.bin', 'pkg']); // not the caches of the repository (names starting with a dot)
    expect(readFileSync(join(w.dir, 'node_modules/pkg/index.js'), 'utf8')).toBe(
      'module.exports = 1;\n',
    );
    writeFileSync(join(w.dir, 'node_modules/.cache-test'), 'x'); // writing here does not touch the repository
    expect(existsSync(join(f.root, 'node_modules/.cache-test'))).toBe(false);
    expect(git(w.dir, 'ls-files')).not.toContain('node_modules');
  });

  it('refuses another arm, a patch that does not apply and a commit that does not exist, and leaves no folder behind', async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'wd-root-')); // a folder of its own, so the count does not depend on the rest of the temporary folder
    const base = { repoRoot: f.root, start: f.start, patchPath: f.patch, tmpRoot };
    await expect(createWorkdir({ ...base, arm: 'other' })).rejects.toThrow('arm');
    const bad = join(f.root, '..', 'bad.patch');
    writeFileSync(bad, 'not a patch');
    await expect(createWorkdir({ ...base, patchPath: bad, arm: 'guided' })).rejects.toThrow();
    await expect(createWorkdir({ ...base, start: 'f'.repeat(40), arm: 'guided' })).rejects.toThrow(
      'starting commit',
    );
    expect(readdirSync(tmpRoot)).toEqual([]);
  });

  it('reports a failed archive as a failed extraction even when the archive ends after the extraction has finished', async () => {
    // A stand-in git whose archive command fails after a delay: the extraction (tar) sees an empty input and ends first, as it can under load.
    const bin = mkdtempSync(join(tmpdir(), 'wd-bin-'));
    const real = execFileSync('which', ['git'], { encoding: 'utf8' }).trim();
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh\ncase "$*" in *" archive "*) exec 1>&-; sleep 0.3; exit 1;; esac\nexec ${real} "$@"\n`,
    );
    chmodSync(join(bin, 'git'), 0o755);
    const tmpRoot = mkdtempSync(join(tmpdir(), 'wd-root-'));
    const saved = process.env.PATH;
    process.env.PATH = `${bin}:${saved ?? ''}`;
    try {
      await expect(
        createWorkdir({
          repoRoot: f.root,
          start: f.start,
          patchPath: f.patch,
          arm: 'guided',
          tmpRoot,
        }),
      ).rejects.toThrow('starting commit');
    } finally {
      process.env.PATH = saved;
    }
    expect(readdirSync(tmpRoot)).toEqual([]);
  });
});
