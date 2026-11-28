import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prerequisiteProblem, vitestArgs } from '../scripts/test-emulator.mjs';
import { RUN_SAMPLES } from './support/samples.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('the documented run of the examples', () => {
  it('builds the emulator command for all emulator tests when no option is given, as before', () => {
    expect(vitestArgs([])).toEqual(['run', '--config', 'vitest.emulator.config.ts']);
  });

  it('builds the emulator command for the examples only with --examples', () => {
    expect(vitestArgs(['--examples'])).toEqual([
      'run',
      '--config',
      'vitest.emulator.config.ts',
      'test/emulator/samples-run.test.ts',
      '-t',
      'examples/',
    ]);
  });

  it('refuses any other option, so the command cannot run an arbitrary file', () => {
    expect(vitestArgs(['--anything'])).toBeNull();
    expect(vitestArgs(['test/emulator/../../etc.test.ts'])).toBeNull();
  });

  it('names both examples in the run', () => {
    expect(RUN_SAMPLES).toContain('examples/checkout-and-portal/index.ts');
    expect(RUN_SAMPLES).toContain('examples/entitlement-claims/index.ts');
  });

  it('documents the command in each example README, with no Stripe key or account', () => {
    for (const name of ['checkout-and-portal', 'entitlement-claims']) {
      const readme = readFileSync(join(root, 'examples', name, 'README.md'), 'utf8');
      expect(readme, name).toContain('npm run examples:run');
      expect(readme, name).toMatch(/fake Stripe client/i);
    }
  });

  it('says, before any install, that npm ci must run first, and names no problem once the tools are there', () => {
    expect(prerequisiteProblem('/repo', () => false)).toMatch(/npm ci/);
    expect(prerequisiteProblem('/repo', () => true)).toBeNull();
  });

  it('names npm ci before the command in each example README, and says both examples run', () => {
    for (const name of ['checkout-and-portal', 'entitlement-claims']) {
      const readme = readFileSync(join(root, 'examples', name, 'README.md'), 'utf8');
      const at = readme.indexOf('npm run examples:run');
      expect(readme, name).toMatch(/npm ci/);
      expect(readme.indexOf('npm ci'), name).toBeLessThan(at);
      expect(readme, name).not.toContain("this example's sample run");
      expect(readme, name).toMatch(/both examples/);
    }
  });
});
