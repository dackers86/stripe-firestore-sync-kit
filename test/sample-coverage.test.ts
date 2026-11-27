import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findSamples, root, RUN_SAMPLES } from './support/samples.js';

describe('every sample has a run against the emulator', () => {
  it('finds exactly the samples that are listed as run: a new or moved sample fails here', () => {
    expect([...findSamples().keys()].sort()).toEqual([...RUN_SAMPLES].sort());
  });

  it('and the emulator test has a run for every listed id', () => {
    const test = readFileSync(join(root, 'test/emulator/samples-run.test.ts'), 'utf8');
    for (const id of RUN_SAMPLES) expect(test, id).toContain(`'${id}':`);
  });
});
