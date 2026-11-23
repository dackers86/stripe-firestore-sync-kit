import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMANDS, MAX_FILE, MAX_OUTPUT, createTools } from '../evals/agent-tasks/lib/tools.mjs';

function setup(exec) {
  const dir = mkdtempSync(join(tmpdir(), 'tools-'));
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  writeFileSync(join(outside, 'secret.txt'), 'not for the agent');
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src/a.ts'), 'export const a = 1;\n');
  for (const hidden of ['.git', 'node_modules', 'evals']) {
    mkdirSync(join(dir, hidden), { recursive: true });
    writeFileSync(join(dir, hidden, 'file.txt'), 'hidden');
  }
  symlinkSync(outside, join(dir, 'link'));
  symlinkSync(join(outside, 'secret.txt'), join(dir, 'secret-link.txt'));
  return { dir, outside, tools: createTools({ dir, exec }) };
}

describe('the paths the tools accept', () => {
  const { dir, outside, tools } = setup();

  it('reads and writes inside the working copy, also in a new folder', () => {
    expect(tools.read_file({ path: 'src/a.ts' })).toEqual({
      ok: true,
      content: 'export const a = 1;\n',
    });
    expect(tools.write_file({ path: 'test/new/x.test.ts', content: 'hi' })).toEqual({ ok: true });
    expect(readFileSync(join(dir, 'test/new/x.test.ts'), 'utf8')).toBe('hi');
  });

  it('refuses a path that is absolute, climbs out, names a hidden folder or is not text', () => {
    const bad = [
      '/etc/passwd',
      '../x',
      'src/../../x',
      'src/../../../etc/passwd',
      '.git/config',
      'node_modules/file.txt',
      'evals/file.txt',
      'src/.git/x',
      '',
      'a\0b',
      undefined,
      5,
      null,
      {},
    ];
    for (const path of bad) {
      expect(tools.read_file({ path }), String(path)).toEqual({
        ok: false,
        error: 'that path is not allowed',
      });
      expect(tools.write_file({ path, content: 'x' }), String(path)).toEqual({
        ok: false,
        error: 'that path is not allowed',
      });
    }
    expect(tools.list_dir({ path: '../' }).ok).toBe(false);
    expect(tools.list_dir({ path: '.git' }).ok).toBe(false);
  });

  it('refuses a link that leads outside, for reading and for writing, and writes nothing there', () => {
    for (const path of ['link/secret.txt', 'secret-link.txt', 'link']) {
      expect(tools.read_file({ path }), path).toEqual({
        ok: false,
        error: 'that path is not allowed',
      });
    }
    expect(tools.write_file({ path: 'link/new.txt', content: 'x' }).ok).toBe(false);
    expect(tools.write_file({ path: 'secret-link.txt', content: 'x' }).ok).toBe(false);
    expect(readFileSync(join(outside, 'secret.txt'), 'utf8')).toBe('not for the agent');
    expect(() => readFileSync(join(outside, 'new.txt'))).toThrow();
  });

  it('limits what it reads and writes, and says when a file is missing', () => {
    writeFileSync(join(dir, 'big.txt'), 'y'.repeat(MAX_FILE + 50));
    const big = tools.read_file({ path: 'big.txt' });
    expect(big.ok).toBe(true);
    expect(big.content.length).toBeLessThan(MAX_FILE + 100);
    expect(big.content).toContain('[cut: 50 more characters]');
    expect(tools.write_file({ path: 'a.txt', content: 'x'.repeat(MAX_FILE + 1) }).ok).toBe(false);
    expect(tools.write_file({ path: 'a.txt', content: 5 }).ok).toBe(false);
    expect(tools.read_file({ path: 'nope.txt' })).toEqual({
      ok: false,
      error: 'could not read that file',
    });
  });

  it('lists a folder without the hidden ones, folders marked and sorted', () => {
    const listed = tools.list_dir({ path: '.' });
    expect(listed.entries).toEqual(['big.txt', 'link', 'secret-link.txt', 'src/', 'test/']);
    expect(tools.list_dir().entries).toEqual(listed.entries);
    expect(tools.list_dir({ path: 'src' }).entries).toEqual(['a.ts']);
    expect(tools.list_dir({ path: 'missing' }).ok).toBe(false);
  });
});

describe('the commands an agent may run', () => {
  const calls = [];
  const { tools, dir } = setup(async (file, args, options) => {
    calls.push({ file, args, options });
    return { code: 0, output: 'ok' };
  });

  it('are exactly three, by name', () => {
    expect(Object.keys(COMMANDS)).toEqual(['tests', 'typecheck', 'hygiene']);
  });

  it('start the tests of the given test files, or the whole suite, with the tool and nothing else', async () => {
    expect(
      await tools.run({ name: 'tests', args: ['test/a.test.ts', 'test/sub/b.test.mjs'] }),
    ).toEqual({ ok: true, exitCode: 0, output: 'ok' });
    await tools.run({ name: 'tests' });
    expect(calls[0].file.endsWith('node_modules/.bin/vitest')).toBe(true);
    expect(calls[0].args).toEqual(['run', 'test/a.test.ts', 'test/sub/b.test.mjs']);
    expect(calls[1].args).toEqual(['run']);
    expect(calls[0].options.cwd.endsWith(dir.split('/').pop())).toBe(true);
  });

  it('start the type check and the hygiene check with fixed arguments only', async () => {
    await tools.run({ name: 'typecheck' });
    await tools.run({ name: 'hygiene' });
    expect(calls.at(-2).args).toEqual(['--noEmit']);
    expect(calls.at(-1).file).toBe(process.execPath);
    expect(calls.at(-1).args).toEqual(['scripts/standards-check.mjs', 'hygiene', '.']);
  });

  it('refuse any other name, and arguments that are not test files or are not allowed', async () => {
    const before = calls.length;
    const refused = [
      { name: 'shell', args: ['ls'] },
      { name: 'git', args: ['log'] },
      { name: 'npm', args: ['publish'] },
      { name: 'constructor' },
      { name: '__proto__' },
      { name: 'tests', args: ['test/a.test.ts; rm -rf /'] },
      { name: 'tests', args: ['../test/a.test.ts'] },
      { name: 'tests', args: ['test/../../etc/x.test.ts'] },
      { name: 'tests', args: ['src/a.ts'] },
      { name: 'tests', args: ['--config', 'x'] },
      { name: 'tests', args: [5] },
      { name: 'tests', args: 'test/a.test.ts' },
      { name: 'typecheck', args: ['--help'] },
      { name: 'hygiene', args: ['secrets', 'x'] },
      {},
      undefined,
    ];
    for (const input of refused) {
      expect((await tools.run(input)).ok, JSON.stringify(input)).toBe(false);
    }
    expect(calls.length).toBe(before); // none of them started anything
  });

  it('give the command a minimal environment: no key, no token, nothing but a path and flags', async () => {
    process.env['STRIPE_TEST_SECRET_KEY'] = 'should-not-travel';
    process.env['GH_TOKEN'] = 'should-not-travel';
    await tools.run({ name: 'tests' });
    const env = calls.at(-1).options.env;
    delete process.env['STRIPE_TEST_SECRET_KEY'];
    delete process.env['GH_TOKEN'];
    expect(Object.keys(env).sort()).toEqual(['CI', 'HOME', 'NODE_ENV', 'PATH']);
    expect(JSON.stringify(env)).not.toContain('should-not-travel');
    expect(calls.at(-1).options.timeout).toBe(180_000);
  });

  it('cut long output, and report a failing command with its exit code', async () => {
    const long = setup(async () => ({ code: 1, output: 'z'.repeat(MAX_OUTPUT + 30) }));
    const result = await long.tools.run({ name: 'tests' });
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('[cut: 30 more characters]');
    expect(result.output.length).toBeLessThan(MAX_OUTPUT + 60);
  });
});
