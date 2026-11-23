import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';

const root = new URL('..', import.meta.url).pathname;
const tasks = loadTasks(new URL('../evals/agent-tasks/tasks/', import.meta.url).pathname);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const shallow = (() => {
  try {
    return git('rev-parse', '--is-shallow-repository') === 'true';
  } catch {
    return true;
  }
})();

describe('the pin of the tasks', () => {
  it('has nine tasks that start from one and the same commit', () => {
    expect(tasks).toHaveLength(9);
    expect(new Set(tasks.map((t) => t.start)).size).toBe(1);
  });

  it.skipIf(shallow)('is a commit of this repository that main has as an ancestor', () => {
    const start = tasks[0]?.start ?? '';
    expect(() => git('cat-file', '-e', `${start}^{commit}`)).not.toThrow();
    expect(() => git('merge-base', '--is-ancestor', start, 'HEAD')).not.toThrow();
  });

  it('keeps the run report out of the README: counts and findings of a run live in an issue, not in the tree', () => {
    const readme = readFileSync(new URL('../evals/agent-tasks/README.md', import.meta.url), 'utf8');
    expect(readme).not.toMatch(/^## A first run/m);
    expect(readme).not.toMatch(/qwen/i);
    expect(readme).not.toMatch(/^## The removal list is empty/m);
    expect(readme).toMatch(/^## Run reports$/m);
    expect(readme).toMatch(/issue/i);
  });
});
