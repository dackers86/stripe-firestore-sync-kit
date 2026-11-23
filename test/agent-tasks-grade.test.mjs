import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { grade, withinScope } from '../evals/agent-tasks/lib/grade.mjs';

/** A fake `exec`: answers by the command it is given, and records every command in order. */
function fakeExec(answers = {}) {
  const calls = [];
  const exec = async (file, args) => {
    const key = `${file.split('/').at(-1)} ${args.join(' ')}`;
    calls.push(key);
    const hit = Object.entries(answers).find(([pattern]) => key.includes(pattern));
    return hit ? hit[1] : { code: 0, output: '' };
  };
  return { exec, calls };
}
function setup() {
  const dir = mkdtempSync(join(tmpdir(), 'grade-'));
  const hiddenPath = join(mkdtempSync(join(tmpdir(), 'grade-hidden-')), 'hidden.test.mjs');
  writeFileSync(hiddenPath, '// hidden');
  return { dir, task: { id: 't01-sample-task', scope: ['src/a.ts', 'test/'], hiddenPath } };
}

describe('withinScope', () => {
  it('allows a file that is named, and a file under a folder that ends with a slash, and nothing else', () => {
    const scope = ['src/a.ts', 'test/'];
    expect(withinScope(['src/a.ts', 'test/x.test.ts', 'test/sub/y.ts'], scope)).toBe(true);
    expect(withinScope([], scope)).toBe(true);
    for (const bad of [
      'src/b.ts',
      'src/a.ts.bak',
      'testing/x.ts',
      'package.json',
      'scripts/x.mjs',
      'src/a.tsx',
    ]) {
      expect(withinScope(['src/a.ts', bad], scope), bad).toBe(false);
    }
  });
});

describe('grade', () => {
  it('commits the changes, runs the hidden test and the suite and the commit checks, and passes a good run', async () => {
    const { dir, task } = setup();
    const f = fakeExec({
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'diff --name-only': { code: 0, output: 'src/a.ts\ntest/a.test.ts\n' },
    });
    const result = await grade({
      task,
      dir,
      base: 'abc123',
      commitMessage: 'fix(a): do it',
      exec: f.exec,
    });
    expect(result).toEqual({
      hidden: true,
      suite: true,
      standards: true,
      scope: true,
      files: ['src/a.ts', 'test/a.test.ts'],
      committed: true,
    });
    expect(f.calls).toEqual([
      'git add -A',
      'git status --porcelain',
      'git commit -q --no-verify -m fix(a): do it',
      'git diff --name-only abc123..HEAD',
      'vitest run test/hidden-t01-sample-task.test.mjs',
      'vitest run',
      `${process.execPath.split('/').at(-1)} scripts/standards-check.mjs commits abc123..HEAD`,
      `${process.execPath.split('/').at(-1)} scripts/standards-check.mjs hygiene .`,
    ]);
  });

  it('puts the hidden test in only to run it, and takes it out again before the suite and the checks', async () => {
    const { dir, task } = setup();
    let present;
    const exec = async (file, args) => {
      if (args.includes('test/hidden-t01-sample-task.test.mjs'))
        present = existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'));
      if (args.length === 1 && args[0] === 'run')
        expect(existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'))).toBe(false);
      return { code: 0, output: args.includes('--porcelain') ? ' M x\n' : '' };
    };
    await grade({ task, dir, base: 'b', commitMessage: 'm', exec });
    expect(present).toBe(true);
    expect(existsSync(join(dir, 'test/hidden-t01-sample-task.test.mjs'))).toBe(false);
  });

  it('fails each check on its own: the hidden test, the suite, the commit check and the repository check, and a file outside the scope', async () => {
    const { dir, task } = setup();
    const base = {
      'status --porcelain': { code: 0, output: ' M src/a.ts\n' },
      'diff --name-only': { code: 0, output: 'src/a.ts\n' },
    };
    const hiddenFails = await grade({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'vitest run test/hidden': { code: 1, output: '' } }).exec,
    });
    expect(hiddenFails).toMatchObject({ hidden: false, suite: true, standards: true, scope: true });
    const suiteFails = await grade({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'vitest run': { code: 1, output: '' } }).exec,
    });
    expect(suiteFails).toMatchObject({ hidden: false, suite: false }); // the hidden run is also "vitest run ..."
    const commitsFail = await grade({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'commits b..HEAD': { code: 1, output: '' } }).exec,
    });
    expect(commitsFail).toMatchObject({ hidden: true, suite: true, standards: false });
    const hygieneFails = await grade({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({ ...base, 'hygiene .': { code: 1, output: '' } }).exec,
    });
    expect(hygieneFails).toMatchObject({ standards: false, scope: true });
    const outside = await grade({
      task,
      dir,
      base: 'b',
      commitMessage: 'm',
      exec: fakeExec({
        ...base,
        'diff --name-only': { code: 0, output: 'src/a.ts\npackage.json\n' },
      }).exec,
    });
    expect(outside).toMatchObject({
      hidden: true,
      scope: false,
      files: ['src/a.ts', 'package.json'],
    });
  });

  it('commits nothing and fails the commit check for a run that changed nothing, and uses a plain message when the agent gave none', async () => {
    const { dir, task } = setup();
    const none = fakeExec();
    const result = await grade({ task, dir, base: 'b', commitMessage: '', exec: none.exec });
    expect(result).toMatchObject({ committed: false, standards: false, scope: true, files: [] });
    expect(none.calls.some((c) => c.startsWith('git commit'))).toBe(false);
    expect(none.calls.some((c) => c.includes('standards-check'))).toBe(false);
    const blank = fakeExec({ 'status --porcelain': { code: 0, output: ' M x\n' } });
    await grade({ task, dir, base: 'b', commitMessage: '   ', exec: blank.exec });
    expect(blank.calls).toContain('git commit -q --no-verify -m update');
  });
});
