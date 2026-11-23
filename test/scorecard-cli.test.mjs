import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { main, parseArgs } from '../scripts/scorecard.mjs';

const GOOD_RUN = async (file, args) => {
  const key = `${file} ${args.join(' ')}`;
  if (key.includes('standards-check.mjs commits'))
    return { code: 0, output: 'commits: 0 violation(s)' };
  if (key.includes('standards-check.mjs hygiene'))
    return { code: 1, output: 'hygiene: 4 violation(s)' };
  if (key.includes('check-licences')) return { code: 0, output: '1 packages, 0 failure(s)' };
  throw new Error('could not start');
};
const noFiles = () => {
  throw new Error('ENOENT');
};

describe('parseArgs', () => {
  it('reads --offline and refuses anything else', () => {
    expect(parseArgs([])).toEqual({ offline: false });
    expect(parseArgs(['--offline'])).toEqual({ offline: true });
    for (const bad of [['--nope'], ['offline'], ['--offline', 'x']])
      expect(() => parseArgs(bad), JSON.stringify(bad)).toThrow(/usage/);
  });
});

describe('main', () => {
  it('prints the table, the ranked list and what could not be read, and exits 0, with a sensor that cannot be read shown as unknown', async () => {
    const lines = [];
    const code = await main(['--offline'], {
      run: GOOD_RUN,
      readText: noFiles,
      out: (l) => lines.push(l),
    });
    const text = lines.join('\n');
    expect(code).toBe(0);
    expect(text).toContain('| Dimension | Result | Target | Score |');
    expect(text).toContain(
      '| Commit standards (changes since origin/main) | 0 violations | 0 violations | 100 of 100 |',
    );
    expect(text).toContain('| Repository hygiene | 4 violations | 0 violations | 60 of 100 |');
    expect(text).toContain('| Tests | unknown | 0 failing tests | unknown |');
    expect(text).toContain('1. Repository hygiene: 4 violations, target 0 violations');
    expect(text).toContain('  - Tests: no test results: run npm run test:coverage first');
    expect(text).toContain('  - Oldest open issue: skipped (--offline)');
    expect(text).not.toMatch(/Tests \| 0 /); // an unreadable sensor is not shown as zero
  });

  it('refuses a bad option with a plain line and exit 2, and prints no scorecard', async () => {
    const out = [];
    const err = [];
    expect(
      await main(['--nope'], {
        run: GOOD_RUN,
        readText: noFiles,
        out: (l) => out.push(l),
        err: (l) => err.push(l),
      }),
    ).toBe(2);
    expect(err).toEqual(['usage: scorecard [--offline]']);
    expect(out).toEqual([]);
  });

  it('runs from the command line in a folder with none of the sensors: exit 0, every dimension unknown or skipped, nothing written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scorecard-'));
    const run = spawnSync(
      process.execPath,
      [new URL('../scripts/scorecard.mjs', import.meta.url).pathname, '--offline'],
      { cwd: dir, encoding: 'utf8' },
    );
    expect(run.status).toBe(0);
    expect(run.stdout).toContain('Could not be read, so not scored and not ranked:');
    expect(run.stdout.match(/\| unknown \|$/gm)).toHaveLength(8);
    expect(run.stdout).toContain('nothing: every dimension that could be read meets its target');
    expect(readdirSync(dir)).toEqual([]); // the script wrote nothing
    expect(
      spawnSync(
        process.execPath,
        [new URL('../scripts/scorecard.mjs', import.meta.url).pathname, '--bad'],
        { cwd: dir, encoding: 'utf8' },
      ).status,
    ).toBe(2);
  });
});
