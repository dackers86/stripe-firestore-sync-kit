import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { nullAgent, reference, referenceMessage } from '../evals/agent-tasks/lib/agents.mjs';
import { loadTasks } from '../evals/agent-tasks/lib/tasks.mjs';

const tasks = loadTasks(new URL('../evals/agent-tasks/tasks/', import.meta.url).pathname);
const git = (cwd, ...args) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  }).trim();

describe('the reference agent', () => {
  it('writes a commit message that the repository itself accepts, for every task', () => {
    for (const task of tasks) {
      const message = referenceMessage(task);
      expect(message.length, task.id).toBeLessThanOrEqual(72);
      expect(
        () =>
          execFileSync(process.execPath, ['scripts/standards-check.mjs', 'commit', message], {
            stdio: 'pipe',
          }),
        message,
      ).not.toThrow();
    }
    expect(referenceMessage(tasks[0])).toBe('fix(webhook): correct body limit boundary');
  });

  it('puts the code back by applying the patch in reverse, adds the hidden test as its own test, and says it finished', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ref-'));
    git(dir, 'init', '-q');
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src/a.txt'), 'one\nTWO\nthree\n'); // the regression is in place
    const root = mkdtempSync(join(tmpdir(), 'ref-task-'));
    const patchPath = join(root, 'setup.patch');
    writeFileSync(
      patchPath,
      [
        'diff --git a/src/a.txt b/src/a.txt',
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
    const hiddenPath = join(root, 'hidden.test.mjs');
    writeFileSync(hiddenPath, '// the test');
    const result = await reference(
      { id: 't07-some-thing', scope: ['src/webhook/a.ts', 'test/'], patchPath, hiddenPath },
      { dir },
    );
    expect(readFileSync(join(dir, 'src/a.txt'), 'utf8')).toBe('one\ntwo\nthree\n');
    expect(readFileSync(join(dir, 'test/some-thing.test.mjs'), 'utf8')).toBe('// the test');
    expect(result).toEqual({
      steps: 0,
      finished: true,
      commitMessage: 'fix(webhook): correct some thing',
    });
  });
});

describe('the null agent', () => {
  it('changes nothing and gives no commit message', async () => {
    expect(await nullAgent()).toEqual({ steps: 0, finished: true, commitMessage: '' });
    expect(existsSync(join(tmpdir(), 'never-created'))).toBe(false);
  });
});
