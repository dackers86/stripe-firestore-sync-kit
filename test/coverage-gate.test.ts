import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import config from '../vitest.config.js';

const VITEST = join(import.meta.dirname, '..', 'node_modules', 'vitest', 'vitest.mjs');

/** Each of these starts a second test run, which can pass the default limit of 5 seconds on a loaded machine. */
const SPAWN_LIMIT_MS = 30_000;

/** Runs vitest on one small test file with coverage and extra flags; the report goes to a temporary folder. */
function run(...flags: string[]) {
  const reports = mkdtempSync(join(tmpdir(), 'cov-gate-'));
  return spawnSync(
    process.execPath,
    [
      VITEST,
      'run',
      'test/index.test.ts',
      '--coverage',
      `--coverage.reportsDirectory=${reports}`,
      '--reporter=dot',
      ...flags,
    ],
    { cwd: join(import.meta.dirname, '..'), encoding: 'utf8', env: { ...process.env, CI: '' } },
  );
}

describe('the coverage gate', () => {
  const coverage = config.test?.coverage;
  const thresholds = coverage?.thresholds as Record<string, unknown> | undefined;

  it('asks for 90 percent on all four measures, and 60 per file', () => {
    for (const key of ['statements', 'branches', 'functions', 'lines']) {
      expect(thresholds?.[key], key).toBe(90);
      expect((thresholds?.['perFile'] as Record<string, number> | undefined)?.[key], key).toBe(60);
    }
  });

  it('writes the text, summary and JSON summary reports and the JUnit results', () => {
    expect(coverage?.reporter).toEqual(['text', 'text-summary', 'json-summary']);
    expect(config.test?.reporters).toEqual([
      'default',
      ['junit', { outputFile: 'coverage/junit.xml' }],
    ]);
  });

  it(
    'exits with a failure and names the measure when the overall coverage is below a threshold',
    () => {
      const result = run('--coverage.thresholds.statements=99');
      expect(result.status).toBe(1);
      expect(result.stderr + result.stdout).toContain('does not meet global threshold (99%)');
    },
    SPAWN_LIMIT_MS,
  );

  it(
    'exits with a failure and names the file when one file is below the per-file floor',
    () => {
      const result = run(
        '--coverage.thresholds.statements=0',
        '--coverage.thresholds.branches=0',
        '--coverage.thresholds.functions=0',
        '--coverage.thresholds.lines=0',
        '--coverage.thresholds.perFile.statements=50',
      );
      expect(result.status).toBe(1);
      expect(result.stderr + result.stdout).toContain(
        'does not meet per-file threshold (50%) for src/',
      );
    },
    SPAWN_LIMIT_MS,
  );

  it(
    'exits cleanly when every threshold is met',
    () => {
      const result = run(
        '--coverage.thresholds.statements=0',
        '--coverage.thresholds.branches=0',
        '--coverage.thresholds.functions=0',
        '--coverage.thresholds.lines=0',
        '--coverage.thresholds.perFile=false',
      );
      expect(result.status).toBe(0);
    },
    SPAWN_LIMIT_MS,
  );
});
