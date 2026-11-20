import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLOWED_EMPTY, findEmptyFiles, run } from '../scripts/check-empty-files.mjs';
import { withoutGitEnv } from '../scripts/git-env.mjs';

/** A throwaway git repository with the given files tracked (`git add`, no commit needed). */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'empty-check-'));
  execFileSync('git', ['init', '-q'], { cwd: root, env: withoutGitEnv() });
  for (const [name, content] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, content);
  }
  execFileSync('git', ['add', '-A'], { cwd: root, env: withoutGitEnv() });
  return root;
}
const capture = () => {
  const lines = { out: [], err: [] };
  return { lines, out: (l) => lines.out.push(l), err: (l) => lines.err.push(l) };
};

describe('check-empty-files', () => {
  it('passes a clean tree and says how many files it looked at', () => {
    const root = repo({ 'a.md': 'text', 'src/b.ts': 'x', 'c.json': '{}' });
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(0);
    expect(c.lines.out).toEqual(['check:empty-files: 3 tracked files, 0 empty']);
    expect(c.lines.err).toEqual([]);
    rmSync(root, { recursive: true });
  });

  it('fails when a tracked file is zero bytes and names every such file, nothing else', () => {
    const root = repo({ 'a.md': 'text', 'okf/log.md': '', 'docs/x.md': '', 'ok.txt': 'x' });
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err.sort()).toEqual(['docs/x.md is empty', 'okf/log.md is empty']);
    expect(c.lines.out).toEqual(['check:empty-files: 4 tracked files, 2 empty']);
    rmSync(root, { recursive: true });
  });

  it('fails for a file that was emptied after it was tracked with content', () => {
    const root = repo({ 'okf/log.md': 'lines\nmore' });
    writeFileSync(join(root, 'okf/log.md'), '');
    expect(run({ root, out: () => undefined, err: () => undefined })).toBe(1);
    rmSync(root, { recursive: true });
  });

  it('passes a file that is on the allowlist, and still fails the others', () => {
    const root = repo({ '.keep': '', 'okf/log.md': '' });
    const c = capture();
    expect(run({ root, allow: ['.keep'], out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual(['okf/log.md is empty']);
    expect(
      run({ root, allow: ['.keep', 'okf/log.md'], out: () => undefined, err: () => undefined }),
    ).toBe(0);
    rmSync(root, { recursive: true });
  });

  it('expects no empty tracked file: the allowlist is empty', () => {
    expect(ALLOWED_EMPTY).toEqual([]);
  });

  it('ignores an untracked empty file, a tracked file deleted from the working tree and a symbolic link', () => {
    const root = repo({ 'a.md': 'text', 'gone.md': 'x' });
    writeFileSync(join(root, 'untracked.md'), '');
    rmSync(join(root, 'gone.md'));
    symlinkSync('a.md', join(root, 'link.md'));
    execFileSync('git', ['add', 'link.md'], { cwd: root, env: withoutGitEnv() });
    expect(run({ root, out: () => undefined, err: () => undefined })).toBe(0);
    rmSync(root, { recursive: true });
  });

  it('reports a directory that is not a git repository with its own code', () => {
    const root = mkdtempSync(join(tmpdir(), 'empty-check-none-'));
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(2);
    expect(c.lines.err).toEqual(['check:empty-files: not a git repository or git is missing']);
    rmSync(root, { recursive: true });
  });

  it('findEmptyFiles matches the allowlist by exact path only', () => {
    const root = repo({ 'a/.keep': '', '.keep': '' });
    expect(findEmptyFiles(root, ['a/.keep', '.keep'], ['.keep'])).toEqual(['a/.keep']);
    rmSync(root, { recursive: true });
  });

  it('reads the repository at the given root even when GIT_DIR and GIT_INDEX_FILE name another one, as inside `git rebase --exec`', () => {
    const other = repo({ 'other.md': 'x' });
    const root = repo({ 'okf/log.md': '' });
    const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE };
    process.env.GIT_DIR = join(other, '.git');
    process.env.GIT_INDEX_FILE = join(other, '.git', 'index');
    try {
      const c = capture();
      expect(run({ root, out: c.out, err: c.err })).toBe(1);
      expect(c.lines.err).toEqual(['okf/log.md is empty']);
    } finally {
      for (const [key, value] of [
        ['GIT_DIR', saved.dir],
        ['GIT_INDEX_FILE', saved.index],
      ]) {
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      }
    }
    expect(
      execFileSync('git', ['ls-files'], { cwd: other, encoding: 'utf8', env: withoutGitEnv() }),
    ).toBe('other.md\n');
    rmSync(other, { recursive: true });
    rmSync(root, { recursive: true });
  });

  it('withoutGitEnv drops every GIT_ variable and keeps the rest', () => {
    expect(
      withoutGitEnv({
        GIT_DIR: 'a',
        GIT_INDEX_FILE: 'b',
        GIT_WORK_TREE: 'c',
        PATH: 'p',
        HOME: 'h',
        GITHUB_ACTIONS: 'x',
      }),
    ).toEqual({ PATH: 'p', HOME: 'h', GITHUB_ACTIONS: 'x' });
  });

  it('fails when no file is tracked at all: a check of nothing must not pass', () => {
    const root = repo({});
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual(['check:empty-files: 0 tracked files: nothing was checked']);
    rmSync(root, { recursive: true });
  });
});
