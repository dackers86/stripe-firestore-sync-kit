// The tasks of the agent evaluation. A task is a folder: task.json, setup.patch (the regression that the agent has to fix) and hidden.test.mjs (the
// test that decides whether it was fixed; it is copied into a working copy only when a run is graded, so an agent never sees it).
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const CHECKS = ['hidden', 'suite', 'standards', 'scope'];
const ID = /^t\d{2}-[a-z0-9-]{3,50}$/;
const SHA = /^[0-9a-f]{40}$/;

/** Checks the fields of one task and throws a plain error naming the task when one is wrong. */
export function validateTask(task) {
  const fail = (why) => {
    throw new Error(`task ${String(task?.id)}: ${why}`);
  };
  if (typeof task?.id !== 'string' || !ID.test(task.id))
    fail('the id must look like t01-short-name');
  if (typeof task.title !== 'string' || task.title.length < 10)
    fail('the title is missing or too short');
  if (typeof task.prompt !== 'string' || task.prompt.length < 80 || task.prompt.length > 1500)
    fail('the prompt must be 80 to 1500 characters');
  if (typeof task.start !== 'string' || !SHA.test(task.start))
    fail('start must be a full commit hash');
  if (!Array.isArray(task.scope) || task.scope.length === 0)
    fail('scope must list at least one path');
  for (const entry of task.scope) {
    if (typeof entry !== 'string' || entry.startsWith('/') || entry.includes('..') || entry === '')
      fail('every scope entry must be a relative path inside the repository');
  }
  if (
    !Array.isArray(task.checks) ||
    task.checks.length === 0 ||
    task.checks.some((c) => !CHECKS.includes(c))
  )
    fail(`checks must be a list of ${CHECKS.join(', ')}`);
  return task;
}

/** Every task of a folder, checked, in id order, with the paths of its patch and its hidden test. */
export function loadTasks(dir) {
  const tasks = readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => {
      const base = join(dir, entry.name);
      const task = validateTask(JSON.parse(readFileSync(join(base, 'task.json'), 'utf8')));
      if (task.id !== entry.name)
        throw new Error(`task ${task.id}: the folder is named ${entry.name}`);
      const patchPath = join(base, 'setup.patch');
      const hiddenPath = join(base, 'hidden.test.mjs');
      for (const path of [patchPath, hiddenPath]) {
        if (!existsSync(path)) throw new Error(`task ${task.id}: ${path} is missing`);
      }
      return { ...task, patchPath, hiddenPath };
    })
    .sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(tasks.map((t) => t.id)).size !== tasks.length)
    throw new Error('two tasks share an id');
  return tasks;
}
