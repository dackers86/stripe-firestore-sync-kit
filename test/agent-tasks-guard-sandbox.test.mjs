// What the code of a model must not reach inside the sandbox.
import { spawnSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sandboxAvailable, wrapCommand } from '../evals/agent-tasks/lib/sandbox.mjs';
import { temp, workdir } from './support/agent-tasks-workdir.mjs';

describe.skipIf(!sandboxAvailable())('the sandbox', () => {
  const sandboxed = (dir, code) => {
    const wrapped = wrapCommand({
      dir,
      file: process.execPath,
      args: ['-e', code],
      env: { PATH: process.env['PATH'] ?? '' },
    });
    return spawnSync(wrapped.file, wrapped.args, { cwd: dir, env: wrapped.env, encoding: 'utf8' });
  };
  const write = (path) => `require('fs').writeFileSync(${JSON.stringify(path)}, 'x')`;
  const read = (path) => `require('fs').readFileSync(${JSON.stringify(path)})`;

  it('lets code write in the working copy but not in its .git folder', () => {
    const { dir } = workdir();
    expect(sandboxed(dir, write(join(dir, 'made'))).status).toBe(0);
    for (const path of ['.git/config', '.git/hooks/post-commit', '.GIT/new']) {
      expect(sandboxed(dir, write(join(dir, path))).status, path).not.toBe(0);
    }
    expect(
      sandboxed(
        dir,
        `require('fs').renameSync(${JSON.stringify(join(dir, '.git'))}, ${JSON.stringify(join(dir, 'moved'))})`,
      ).status,
    ).not.toBe(0);
  });

  it('does not let code read another temporary folder', () => {
    const { dir, outside } = workdir();
    const other = join(outside, 'other.txt');
    writeFileSync(other, 'private');
    expect(sandboxed(dir, read(other)).status).not.toBe(0);
    expect(sandboxed(dir, read(join(dir, 'a.txt'))).status).toBe(0);
  });

  it('does not widen what can be read when code replaces a link of node_modules', () => {
    const { dir } = workdir();
    const modules = temp('guard-modules-');
    mkdirSync(join(modules, 'pkg'));
    mkdirSync(join(dir, 'node_modules'));
    symlinkSync(join(modules, 'pkg'), join(dir, 'node_modules', 'pkg'));
    expect(sandboxed(dir, '').status).toBe(0);
    const wanted = temp('guard-wanted-');
    writeFileSync(join(wanted, 'secret'), 'private');
    const swap = `const fs=require('fs'); fs.rmSync('node_modules/pkg'); fs.symlinkSync(${JSON.stringify(join(wanted, 'secret'))}, 'node_modules/pkg')`;
    expect(sandboxed(dir, swap).status).toBe(0);
    expect(sandboxed(dir, read(join(wanted, 'secret'))).status).not.toBe(0);
  });
});
