import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { GUIDANCE_PATHS, TRUSTED_CHECKER_PATHS } from '../evals/agent-tasks/lib/workdir.mjs';
import { compare } from '../scripts/evals-gate-compare.mjs';

const root = new URL('../', import.meta.url).pathname;
const read = (path) => readFileSync(`${root}${path}`, 'utf8');
const json = (path) => JSON.parse(read(path));

describe('evals/gate/config.json', () => {
  const config = json('evals/gate/config.json');

  it('has exactly the keys that the poller reads, and starts switched off', () => {
    expect(Object.keys(config).sort()).toEqual([
      'enabled',
      'guidance_paths',
      'harness_path',
      'max_per_day',
      'schemaVersion',
    ]);
    expect(config.schemaVersion).toBe(1);
    expect(config.enabled).toBe(false); // switched on by a pull request that the owner decides
  });

  it('lists the same guidance paths as the evaluation uses, all plain relative paths', () => {
    expect(config.guidance_paths).toEqual(GUIDANCE_PATHS);
    for (const path of config.guidance_paths)
      expect(path).toMatch(/^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/);
  });

  it('lists every path of the harness, and each exists: the evaluations, the comparison with the files it imports, and the checker that grades', () => {
    expect(Array.isArray(config.harness_path)).toBe(true);
    expect(config.harness_path).toEqual([
      'evals/agent-tasks',
      'evals/standards',
      'scripts/evals-gate-compare.mjs',
      'scripts/evals-gate-reasons.mjs',
      'scripts/evals-gate-records.mjs',
      'scripts/git-env.mjs',
      'scripts/is-main.mjs',
      'scripts/standards-check.mjs',
    ]);
    for (const path of config.harness_path) expect(existsSync(`${root}${path}`), path).toBe(true);
    for (const file of TRUSTED_CHECKER_PATHS) expect(config.harness_path).toContain(file);
    const imports = [
      ...read('scripts/evals-gate-compare.mjs').matchAll(/from '\.\/([a-z-]+\.mjs)'/g),
    ].map((m) => `scripts/${m[1]}`);
    expect(imports.length).toBeGreaterThan(0);
    for (const file of imports) expect(config.harness_path).toContain(file);
    expect(config.harness_path).toEqual([...config.harness_path].sort());
  });

  it('keeps the daily cap to 1 to 6 whole jobs', () => {
    expect(Number.isInteger(config.max_per_day)).toBe(true);
    expect(config.max_per_day).toBeGreaterThanOrEqual(1);
    expect(config.max_per_day).toBeLessThanOrEqual(6);
  });
});

describe('evals/gate/baseline.json', () => {
  it('says there is no baseline yet, with no number in it, and a run against it is not evaluated', () => {
    expect(json('evals/gate/baseline.json')).toEqual({ schemaVersion: 1, baseline: null });
    const facts = {
      model: 'qwen3.5:9b',
      modelDigest: 'a'.repeat(12),
      temperature: 0.7,
      repeats: 3,
    };
    const cell = { runs: 3, hidden: 3, suite: 3, standards: 3, scope: 3, finished: 3, reasons: [] };
    const result = compare(
      [
        { kind: 'standards', ...facts, arms: { guided: { passed: 36, total: 36 } } },
        { kind: 'smoke', ...facts, arms: { guided: { 't01-body-limit-boundary': cell } } },
      ],
      json('evals/gate/baseline.json'),
    );
    expect(result).toMatchObject({
      verdict: 'error',
      outcome: 'baseline_missing',
      public: 'not evaluated',
    });
  });
});

describe('evals/gate/README.md', () => {
  const text = existsSync(`${root}evals/gate/README.md`) ? read('evals/gate/README.md') : '';

  it('says how the files change and what a repeat at temperature 0 is worth', () => {
    expect(text).toContain('`baseline.json` is changed only by a pull request that states why');
    expect(text).toContain('`config.json` is changed only by a pull request');
    expect(text).toMatch(/temperature above 0/);
    expect(text).toMatch(/identical/);
  });

  it('holds the three public lines, and says that nothing else leaves the host', () => {
    for (const line of [
      'passed',
      'failed: guidance regression, owner has details',
      'not evaluated',
    ]) {
      expect(text).toContain(`\`${line}\``);
    }
    expect(text).toMatch(/nothing else/i);
  });
});
