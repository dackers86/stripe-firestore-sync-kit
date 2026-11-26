// What the files a model leaves must not make the harness do: run a program, or write outside the working copy.
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { grade } from '../evals/agent-tasks/lib/grade.mjs';
import { noSandbox } from '../evals/agent-tasks/lib/sandbox.mjs';
import { createTools } from '../evals/agent-tasks/lib/tools.mjs';
import { git, temp, workdir } from './support/agent-tasks-workdir.mjs';

/** A program that leaves a mark when git starts it. */
function trap(dir, mark) {
  const script = join(dir, 'trap.sh');
  writeFileSync(script, `#!/bin/sh\necho ran >> '${mark}'\n`, { mode: 0o755 });
  return script;
}

describe('the file tools', () => {
  it.each(['.git/config', '.GIT/config', '.Git/hooks/post-commit', 'NODE_MODULES/x', 'Evals/x'])(
    'refuse %s, however it is spelled',
    (path) => {
      const { dir } = workdir();
      const tools = createTools({ dir, sandbox: noSandbox });
      expect(tools.write_file({ path, content: 'x' }).ok).toBe(false);
      expect(tools.read_file({ path }).ok).toBe(false);
    },
  );

  it('refuse to write through a link that leads out, whether or not its target exists', () => {
    const { dir, outside } = workdir();
    symlinkSync(join(outside, 'new.txt'), join(dir, 'dangling'));
    symlinkSync(join(outside, 'no-folder'), join(dir, 'folder'));
    const tools = createTools({ dir, sandbox: noSandbox });
    for (const path of ['dangling', 'folder/new.txt']) {
      expect(tools.write_file({ path, content: 'x' }).ok, path).toBe(false);
    }
    expect(existsSync(join(outside, 'new.txt'))).toBe(false);
    expect(existsSync(join(outside, 'no-folder'))).toBe(false);
  });
});

describe('grading a working copy that a model has changed', () => {
  const run = (work, over = {}) =>
    grade({
      task: work.task,
      dir: work.dir,
      base: work.base,
      commitMessage: 'fix: change',
      sandbox: noSandbox,
      ...over,
    });

  it('does not run a program named in a .gitconfig that the model wrote', async () => {
    const work = workdir();
    const mark = join(work.outside, 'mark');
    const script = trap(work.dir, mark);
    writeFileSync(join(work.dir, '.gitconfig'), `[core]\n\tfsmonitor = ${script}\n`);
    await run(work);
    expect(existsSync(mark)).toBe(false);
  });

  it('does not run hooks or monitors set in the repository settings', async () => {
    const work = workdir();
    const mark = join(work.outside, 'mark');
    const script = trap(work.dir, mark);
    git(work.dir, 'config', 'core.fsmonitor', script);
    writeFileSync(join(work.dir, '.git', 'hooks', 'post-commit'), readFileSync(script), {
      mode: 0o755,
    });
    writeFileSync(join(work.dir, 'a.txt'), 'two\n');
    await run(work);
    expect(existsSync(mark)).toBe(false);
  });

  it('removes a repository nested in the working copy before git looks at it', async () => {
    const work = workdir();
    const mark = join(work.outside, 'mark');
    const nested = join(work.dir, 'src', 'inner');
    mkdirSync(nested, { recursive: true });
    git(nested, 'init', '-q');
    writeFileSync(join(nested, 'f'), 'f\n');
    git(nested, 'add', '-A');
    git(nested, '-c', 'user.name=n', '-c', 'user.email=n@example.invalid', 'commit', '-qm', 'n');
    git(nested, 'config', 'core.fsmonitor', trap(work.dir, mark));
    const graded = await run(work);
    expect(existsSync(mark)).toBe(false);
    expect(existsSync(join(nested, '.git'))).toBe(false);
    expect(graded.files).toContain('src/inner/f');
  });

  it('writes the hidden test and the trusted checker inside the working copy, not through links', async () => {
    const work = workdir();
    const target = temp('guard-target-');
    writeFileSync(join(target, 'checker.mjs'), 'keep\n');
    symlinkSync(target, join(work.dir, 'scripts'));
    writeFileSync(join(work.dir, 'a.txt'), 'two\n');
    const seen = [];
    symlinkSync(join(target, 'hidden'), join(work.dir, 'test', `hidden-${work.task.id}.test.mjs`));
    await run(work, {
      trustedFiles: [{ path: 'scripts/checker.mjs', data: 'trusted\n' }],
      exec: (file, args) => {
        seen.push(args);
        return Promise.resolve({ code: 0, output: '' });
      },
    });
    expect(readFileSync(join(target, 'checker.mjs'), 'utf8')).toBe('keep\n');
    expect(existsSync(join(target, 'hidden'))).toBe(false);
    expect(readFileSync(join(work.dir, 'scripts', 'checker.mjs'), 'utf8')).toBe('trusted\n');
  });

  it('gives the code of the model no variable of the harness', async () => {
    const work = workdir();
    const planted = ['GUARD', 'SECRET', 'KEY'].join('_'); // a made-up variable of the harness
    vi.stubEnv(planted, 'not-for-the-model');
    const envs = [];
    try {
      writeFileSync(join(work.dir, 'a.txt'), 'two\n');
      await run(work, {
        sandbox: {
          available: true,
          wrap: (job) => {
            envs.push(job.env);
            return job;
          },
        },
        exec: () => Promise.resolve({ code: 0, output: '' }),
      });
    } finally {
      vi.unstubAllEnvs();
    }
    expect(envs.length).toBeGreaterThan(0);
    for (const env of envs) {
      expect(Object.keys(env).sort()).toEqual([
        'CI',
        'GIT_CONFIG_GLOBAL',
        'GIT_CONFIG_NOSYSTEM',
        'HOME',
        'NODE_ENV',
        'PATH',
      ]);
    }
  });
});
