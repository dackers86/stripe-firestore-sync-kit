import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadTasks, validateTask } from '../evals/agent-tasks/lib/tasks.mjs';

const good = {
  id: 't01-sample-task',
  title: 'A sample task for the tests',
  prompt: 'x'.repeat(100),
  start: 'a'.repeat(40),
  scope: ['src/a.ts', 'test/'],
  checks: ['hidden', 'standards'],
};

describe('validateTask', () => {
  it('accepts a good task and returns it', () => {
    expect(validateTask(good)).toBe(good);
  });

  it('names the task and the problem for each wrong field', () => {
    const bad = [
      [{ id: 'sample' }, 'the id'],
      [{ title: 'short' }, 'title'],
      [{ prompt: 'too short' }, 'prompt'],
      [{ prompt: 'y'.repeat(1501) }, 'prompt'],
      [{ start: 'main' }, 'start'],
      [{ scope: [] }, 'scope'],
      [{ scope: ['/etc/passwd'] }, 'scope'],
      [{ scope: ['../x'] }, 'scope'],
      [{ scope: [''] }, 'scope'],
      [{ checks: [] }, 'checks'],
      [{ checks: ['hidden', 'nope'] }, 'checks'],
    ];
    for (const [change, word] of bad) {
      expect(() => validateTask({ ...good, ...change }), word).toThrow(
        new RegExp(`task t01-sample-task|task sample.*${word}|${word}`),
      );
    }
    expect(() => validateTask(null)).toThrow(/task undefined/);
  });
});

describe('loadTasks', () => {
  const folder = (files) => {
    const dir = mkdtempSync(join(tmpdir(), 'tasks-'));
    for (const [name, body] of Object.entries(files)) {
      mkdirSync(join(dir, name), { recursive: true });
      for (const [file, text] of Object.entries(body)) writeFileSync(join(dir, name, file), text);
    }
    return dir;
  };
  const full = (id) => ({
    'task.json': JSON.stringify({ ...good, id }),
    'setup.patch': 'x',
    'hidden.test.mjs': 'x',
  });

  it('reads the tasks in id order and gives the paths of the patch and the hidden test', () => {
    const dir = folder({
      't02-second-one': full('t02-second-one'),
      't01-first-one': full('t01-first-one'),
    });
    const tasks = loadTasks(dir);
    expect(tasks.map((t) => t.id)).toEqual(['t01-first-one', 't02-second-one']);
    expect(tasks[0].patchPath).toBe(join(dir, 't01-first-one', 'setup.patch'));
  });

  it('refuses a missing file, a folder named differently from its task, and a broken task', () => {
    expect(() =>
      loadTasks(
        folder({
          't01-first-one': { 'task.json': JSON.stringify({ ...good, id: 't01-first-one' }) },
        }),
      ),
    ).toThrow(/missing/);
    expect(() => loadTasks(folder({ 't09-other-name': full('t01-first-one') }))).toThrow(
      /folder is named/,
    );
    expect(() =>
      loadTasks(
        folder({
          't01-first-one': {
            ...full('t01-first-one'),
            'task.json': JSON.stringify({ id: 't01-first-one' }),
          },
        }),
      ),
    ).toThrow(/task t01-first-one/);
  });
});
