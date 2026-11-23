import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { withoutGitEnv } from '../scripts/git-env.mjs';
import { runHistory } from '../scripts/scan-secrets.mjs';

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});
const git = (cwd, ...args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: withoutGitEnv() }).trim();

// Token-shaped values are built at run time from pieces, so this file never holds one.
const token = ['gh', 'p_', 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2'].join('');
const stripe = ['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0K1l2'].join('_');

function repo() {
  const root = mkdtempSync(join(tmpdir(), 'scan-history-'));
  made.push(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'a@example.test');
  git(root, 'config', 'user.name', 'A');
  return root;
}
function commit(root, name, content, message) {
  writeFileSync(join(root, name), content);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', message);
  return git(root, 'rev-parse', '--short', 'HEAD');
}
const capture = () => {
  const lines = { out: [], err: [] };
  return { lines, out: (l) => lines.out.push(l), err: (l) => lines.err.push(l) };
};

describe('scan-secrets history mode', () => {
  it('passes a clean history and counts its commits', () => {
    const root = repo();
    commit(root, 'a.md', 'one\n', 'docs: one');
    commit(root, 'b.md', 'two\n', 'docs: two');
    const c = capture();
    expect(runHistory({ root, out: c.out, err: c.err })).toBe(0);
    expect(c.lines.out).toEqual(['scan:history: 2 commits, 0 finding(s)']);
  });

  it('finds a token that a later commit removed, naming the commit, file, line and pattern only', () => {
    const root = repo();
    commit(root, 'a.md', 'one\n', 'docs: one');
    const bad = commit(root, 'leak.txt', `ok\nkey ${token}\n`, 'docs: leak');
    commit(root, 'leak.txt', 'ok\n', 'docs: remove');
    const c = capture();
    expect(runHistory({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual([`${bad} leak.txt:2 github-token`]);
    expect(c.lines.out).toEqual(['scan:history: 3 commits, 1 finding(s)']);
    expect(JSON.stringify(c.lines)).not.toContain(token);
  });

  it('reads every branch, not only the checked-out one', () => {
    const root = repo();
    commit(root, 'a.md', 'one\n', 'docs: one');
    git(root, 'checkout', '-q', '-b', 'side');
    const bad = commit(root, 's.txt', `${stripe}\n`, 'docs: side');
    git(root, 'checkout', '-q', '-');
    const c = capture();
    expect(runHistory({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual([`${bad} s.txt:1 stripe-key`]);
  });

  it('reports the line in the new file for a token added after other lines', () => {
    const root = repo();
    commit(root, 'a.txt', 'l1\nl2\nl3\n', 'docs: lines');
    const bad = commit(root, 'a.txt', `l1\nl2\nl3\nl4\n${token}\n`, 'docs: more');
    const c = capture();
    expect(runHistory({ root, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual([`${bad} a.txt:5 github-token`]);
  });

  it('fails on an empty history and outside a repository, as the tree scan does', () => {
    const empty = repo();
    const c = capture();
    expect(runHistory({ root: empty, out: c.out, err: c.err })).toBe(1);
    expect(c.lines.err).toEqual(['scan:history: 0 commits: nothing was scanned']);
    const none = mkdtempSync(join(tmpdir(), 'scan-history-none-'));
    made.push(none);
    const d = capture();
    expect(runHistory({ root: none, out: d.out, err: d.err })).toBe(2);
    expect(d.lines.err).toEqual(['scan:history: not a git repository or git is missing']);
  });
});
