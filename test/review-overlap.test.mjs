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
});
