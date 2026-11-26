import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;

describe('run.mjs with --results-line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'se-line-'));
  // stands in for the model server of this machine: it records each address asked and answers an empty reply; nothing is contacted
  const server = join(dir, 'server.mjs');
  writeFileSync(
    server,
    `globalThis.fetch = async (url) => {
  process.stderr.write('FETCH ' + url + '\\n');
  return { ok: true, json: async () => ({ message: { content: '{}' }, models: [] }) };
};
`,
  );
  const start = (args) =>
    spawnSync(
      process.execPath,
      ['--import', server, 'evals/standards/run.mjs', '--agent', 'real', ...args],
      {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      },
    );
  const MODEL = ['--ollama', 'fake', '--repeats', '1'];
  const run = (...args) => start([...MODEL, '--owner-approved-model-run', ...args]);

  it.each([
    [[...MODEL, '--temperature', '0']],
    [['--model-cmd', 'node -v']],
    [['--ollama', 'big:cloud', '--temperature', '0']],
  ])('is refused without the flag of the owner, before anything is asked: %j', (args) => {
    const r = start(args);
    expect(r.status).toBe(2);
    expect(r.stderr).toContain('refused without --owner-approved-model-run');
    expect(r.stderr).not.toContain('FETCH');
    expect(r.stdout).toBe('');
  });

  it('starts no program and no model from elsewhere, also with the flag', () => {
    const ran = join(dir, 'ran');
    const program = join(dir, 'program.mjs');
    writeFileSync(
      program,
      `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(ran)}, 'x');`,
    );
    const flag = ['--owner-approved-model-run', '--temperature', '0'];
    for (const args of [
      ['--model-cmd', `${process.execPath} ${program}`],
      ['--ollama', 'big:120b-cloud'],
      ['--ollama', 'fake', '--tag', '../../out'],
    ]) {
      const r = start([...args, ...flag]);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr).not.toContain('FETCH');
    }
    expect(existsSync(ran)).toBe(false);
  });

  it('saves each run in a new folder of its own', () => {
    const saved = () => /saved (.+)/.exec(run('--arm', 'plain', '--temperature', '0').stdout)?.[1];
    const first = saved();
    const second = saved();
    expect(first).toBeDefined();
    expect(dirname(first)).not.toBe(dirname(second));
  });

  it('keeps the text output, and adds one line for both arms when asked', () => {
    const out = join(dir, 'runs.jsonl');
    const r = run('--arm', 'both', '--temperature', '0.5', '--results-line', out);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('repeat 1: 0/12');
    expect(r.stdout).toContain('fake (guided): passes per repeat 0 of 12');
    expect(r.stdout).toContain('fake (plain): passes per repeat 0 of 12');
    const lines = readFileSync(out, 'utf8').split('\n').filter(Boolean);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      kind: 'standards',
      model: 'fake',
      modelDigest: 'unknown',
      temperature: 0.5,
      repeats: 1,
      arms: { guided: { passed: 0, total: 12 }, plain: { passed: 0, total: 12 } },
    });
  });

  it('names the exact guidance of a guided run in the line, and none for a plain run', () => {
    const guided = join(dir, 'guided.jsonl');
    expect(run('--arm', 'guided', '--temperature', '0.5', '--results-line', guided).status).toBe(0);
    const line = JSON.parse(readFileSync(guided, 'utf8').trim());
    expect(Object.keys(line.guidance).sort()).toEqual(['skill', 'standardsBlock', 'template']);
    for (const sha of Object.values(line.guidance)) expect(sha).toMatch(/^[0-9a-f]{40}$/);
    const plain = join(dir, 'plain.jsonl');
    expect(run('--arm', 'plain', '--temperature', '0.5', '--results-line', plain).status).toBe(0);
    expect(JSON.parse(readFileSync(plain, 'utf8').trim())).not.toHaveProperty('guidance');
    const both = join(dir, 'both.jsonl');
    expect(run('--arm', 'both', '--temperature', '0.5', '--results-line', both).status).toBe(0);
    expect(JSON.parse(readFileSync(both, 'utf8').trim()).guidance).toEqual(line.guidance);
  });

  it('needs the temperature that the run used to be stated, and refuses a file inside the repository', () => {
    const noTemperature = run('--arm', 'plain', '--results-line', join(dir, 'x.jsonl'));
    expect(noTemperature.status).toBe(2);
    expect(noTemperature.stderr).toMatch(/--temperature/);
    const inside = run(
      '--arm',
      'plain',
      '--temperature',
      '0',
      '--results-line',
      join(root, 'standards-line-test.jsonl'),
    );
    expect(inside.status).toBe(2);
    expect(inside.stderr).toMatch(/outside the repository/);
  });

  it('writes nothing, and changes nothing, without --results-line', () => {
    const r = run('--arm', 'plain', '--temperature', '0');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('fake (plain): passes per repeat 0 of 12');
  });
});
