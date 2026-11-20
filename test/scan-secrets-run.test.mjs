import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutGitEnv } from '../scripts/git-env.mjs';
import { run } from '../scripts/scan-secrets.mjs';
import { readRange } from '../scripts/standards-check.mjs';

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutGitEnv() });

/** A throwaway repository with the given files tracked. */
function repo(files) {
  const root = mkdtempSync(join(tmpdir(), 'scan-run-'));
  made.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'a@example.test');
  git(root, 'config', 'user.name', 'A');
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(root, name, '..'), { recursive: true });
    writeFileSync(join(root, name), content);
  }
  git(root, 'add', '-A');
  return root;
}
const capture = () => {
  const lines = { out: [], err: [] };
  return { lines, out: (l) => lines.out.push(l), err: (l) => lines.err.push(l) };
};
const secret = ['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');

/** Runs `fn` with GIT_DIR and GIT_INDEX_FILE naming another repository, as inside `git rebase --exec`. */
function withForeignGit(other, fn) {
  const saved = { dir: process.env.GIT_DIR, index: process.env.GIT_INDEX_FILE };
  process.env.GIT_DIR = join(other, '.git');
  process.env.GIT_INDEX_FILE = join(other, '.git', 'index');
  try {
    return fn();
  } finally {
    for (const [key, value] of [
      ['GIT_DIR', saved.dir],
      ['GIT_INDEX_FILE', saved.index],
    ]) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
}

describe('scan-secrets run', () => {
  it('passes a normal tree and counts its files', () => {
    const root = repo({ 'a.md': 'text', 'b/c.txt': 'more' });
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(0);
    expect(c.lines.out).toEqual(['scan:secrets: 2 tracked files, 0 finding(s)']);
  });

  it('fails a finding and names the file, the line and the pattern, never the value', () => {
    const root = repo({ 'leak.txt': `ok\nkey ${secret}\n` });
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual(['leak.txt:2 stripe-key']);
    expect(JSON.stringify(c.lines)).not.toContain(secret);
  });

  it('fails when no file is tracked: a scan of nothing must not pass', () => {
    const root = repo({});
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual(['scan:secrets: 0 tracked files: nothing was scanned']);
    expect(c.lines.out).toEqual(['scan:secrets: 0 tracked files, 0 finding(s)']);
  });

  it('exits 2 outside a git repository', () => {
    const root = mkdtempSync(join(tmpdir(), 'scan-none-'));
    made.push(root);
    const c = capture();
    expect(run({ root, out: c.out, err: c.err })).toBe(2);
    expect(c.lines.err).toEqual(['scan:secrets: not a git repository or git is missing']);
  });

  it('reads the repository at the given root when GIT_DIR and GIT_INDEX_FILE name another one', () => {
    const other = repo({ 'clean.md': 'nothing here' });
    const root = repo({ 'leak.txt': `key ${secret}\n`, 'a.md': 'x' });
    const c = capture();
    const code = withForeignGit(other, () => run({ root, out: c.out, err: c.err }));
    expect(code).toBe(1);
    expect(c.lines.err).toEqual(['leak.txt:1 stripe-key']);
    expect(c.lines.out).toEqual(['scan:secrets: 2 tracked files, 1 finding(s)']);
    expect(git(other, 'ls-files')).toBe('clean.md\n');
  });
});

describe('standards-check readRange', () => {
  it('reads the commits of the repository at cwd even when GIT_DIR names another one', () => {
    const root = repo({ 'a.md': 'one' });
    git(root, 'commit', '-q', '-m', 'docs: first');
    writeFileSync(join(root, 'b.md'), 'two');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'docs: second');
    const other = repo({ 'x.md': 'x' });
    git(other, 'commit', '-q', '-m', 'docs: foreign');
    const commits = withForeignGit(other, () => readRange('HEAD~1..HEAD', root));
    expect(commits).toHaveLength(1);
    expect(commits[0].message).toBe('docs: second');
  });
});
