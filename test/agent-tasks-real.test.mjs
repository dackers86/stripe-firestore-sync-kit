import { describe, expect, it } from 'vitest';
import { CHECKS, loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';

const TASKS_DIR = new URL('../evals/agent-tasks/tasks/', import.meta.url).pathname;

describe('the tasks of the repository', () => {
  const tasks = loadTasks(TASKS_DIR);

  it('are between eight and ten, each with a patch and a hidden test, and all start at one commit', () => {
    expect(tasks.length).toBeGreaterThanOrEqual(8);
    expect(tasks.length).toBeLessThanOrEqual(10);
    expect(new Set(tasks.map((t) => t.start)).size).toBe(1);
    expect(tasks.map((t) => t.id)).toEqual([...tasks.map((t) => t.id)].sort());
  });

  it('give the agent a symptom, never the code change or the name of the hidden test', () => {
    for (const task of tasks) {
      expect(task.prompt, task.id).not.toMatch(/hidden|\bdiff\b|setup\.patch|mutant|stryker/i);
      expect(task.prompt, task.id).not.toMatch(/[<>=]=?\s*\d|\bsize >= /);
      expect(
        task.scope.some((s) => s.startsWith('src/')),
        task.id,
      ).toBe(true);
    }
  });

  it('run every check by default', () => {
    for (const task of tasks) expect(task.checks, task.id).toEqual(CHECKS);
  });
});
