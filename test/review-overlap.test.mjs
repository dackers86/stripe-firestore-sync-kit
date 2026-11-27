import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'review-overlap.mjs');
let repo;

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
function commit(file, text, message) {
  mkdirSync(join(repo, file, '..'), { recursive: true });
  writeFileSync(join(repo, file), text);
  git('add', file);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}
function run(args) {
  const result = spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });
  return { status: result.status, out: result.stdout + result.stderr };
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'review-overlap-'));
  git('init', '-q', '-b', 'main');
  commit('README.md', 'base\n', 'base');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('the review overlap', () => {
  it('reports the reviewer commit that touched a money path the change also touches (exit 1)', () => {
    const mine = commit('src/payments/flag.ts', 'mine\n', 'mine: a payment flag');
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change: another payment flag');
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
    expect(result.out).toContain(mine.slice(0, 7));
    expect(result.out).toContain('src/payments/flag.ts');
  });

  it('reports no overlap for an unrelated commit (exit 0)', () => {
    const mine = commit('docs/notes.md', 'notes\n', 'mine: notes');
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change: a payment flag');
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(0);
  });

  it('refuses an empty list of commits (exit 2), so it never reads as no overlap', () => {
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change');
    const result = run(['--base', 'main', '--head', 'change']);
    expect(result.status).toBe(2);
  });

  it('refuses a commit that does not exist (exit 2)', () => {
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change');
    const result = run([
      '--base',
      'main',
      '--head',
      'change',
      '--commit',
      'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
    ]);
    expect(result.status).toBe(2);
  });

  it('reads the commits from a file, one per line', () => {
    const mine = commit('src/erasure/erase.ts', 'mine\n', 'mine: erasure');
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/erasure/erase.ts', 'change\n', 'change: erasure');
    const list = join(repo, 'reviewer-commits.txt');
    writeFileSync(list, `${mine}\n`);
    const result = run(['--base', 'main', '--head', 'change', '--commits', list]);
    expect(result.status).toBe(1);
    expect(result.out).toContain(mine.slice(0, 7));
  });

  it('follows a rename in the change: a reviewer commit on the old path still overlaps (exit 1)', () => {
    const mine = commit('src/payments/flag.ts', 'mine\n', 'mine: a payment flag');
    git('checkout', '-q', '-b', 'change', 'main');
    mkdirSync(join(repo, 'src/billing'), { recursive: true });
    git('mv', 'src/payments/flag.ts', 'src/billing/flag.ts');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-q',
      '-m',
      'change: move the flag',
    );
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
    expect(result.out).toContain(mine.slice(0, 7));
  });

  it('follows a rename into a money path: a change touching the old name still overlaps (exit 1)', () => {
    commit('src/other/b.ts', 'b\n', 'base b');
    git('checkout', '-q', '-b', 'mine', 'main');
    mkdirSync(join(repo, 'src/payments'), { recursive: true });
    git('mv', 'src/other/b.ts', 'src/payments/b.ts');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-q',
      '-m',
      'mine: move into payments',
    );
    const mine = git('rev-parse', 'HEAD');
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/other/b.ts', 'change\n', 'change: edit b');
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
  });

  it('counts a reviewer commit that touched a money file the change deletes (exit 1)', () => {
    const mine = commit('src/payments/d.ts', 'mine\n', 'mine: a payment file');
    git('checkout', '-q', '-b', 'change', 'main');
    git('rm', '-q', 'src/payments/d.ts');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-q',
      '-m',
      'change: delete the file',
    );
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
  });

  it('counts a reviewer commit whose money file the change moves with its directory (exit 1)', () => {
    const mine = commit('src/payments/a.ts', 'mine\n', 'mine: a payment file');
    git('checkout', '-q', '-b', 'change', 'main');
    git('mv', 'src/payments', 'src/billing');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-q',
      '-m',
      'change: move the directory',
    );
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
  });

  it('exits 2 when the commits file cannot be read, never 1', () => {
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change');
    const result = run([
      '--base',
      'main',
      '--head',
      'change',
      '--commits',
      join(repo, 'missing.txt'),
    ]);
    expect(result.status).toBe(2);
    expect(result.out).toContain('bad input');
  });

  it('exits 2 when the commits file is a directory', () => {
    git('checkout', '-q', '-b', 'change', 'main');
    commit('src/payments/flag.ts', 'change\n', 'change');
    mkdirSync(join(repo, 'a-folder'));
    const result = run(['--base', 'main', '--head', 'change', '--commits', join(repo, 'a-folder')]);
    expect(result.status).toBe(2);
  });

  it('counts a reviewer commit on a file that the change moves into a money path (exit 1)', () => {
    const mine = commit('docs/notes.md', 'mine\n', 'mine: a note');
    git('checkout', '-q', '-b', 'change', 'main');
    mkdirSync(join(repo, 'src/payments'), { recursive: true });
    git('mv', 'docs/notes.md', 'src/payments/notes.ts');
    git(
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.test',
      'commit',
      '-q',
      '-m',
      'change: move the note into payments',
    );
    const result = run(['--base', 'main', '--head', 'change', '--commit', mine]);
    expect(result.status).toBe(1);
    expect(result.out).toContain(mine.slice(0, 7));
  });
});
