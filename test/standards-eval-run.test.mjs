import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = new URL('..', import.meta.url).pathname;

describe('run.mjs with --results-line', () => {
  const dir = mkdtempSync(join(tmpdir(), 'se-line-'));
  const model = join(dir, 'model.mjs');
  writeFileSync(
    model,
    "process.stdin.resume(); process.stdin.on('end', () => console.log('{}'));\n",
  );
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [
        'evals/standards/run.mjs',
        '--agent',
        'real',
        '--model-cmd',
        `${process.execPath} ${model}`,
        '--label',
        'fake',
        '--repeats',
        '1',
        ...args,
      ],
      {
        cwd: root,
        encoding: 'utf8',
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
      },
    );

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
    const r = run('--arm', 'plain');
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('fake (plain): passes per repeat 0 of 12');
  });
});
