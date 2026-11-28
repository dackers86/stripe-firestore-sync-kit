// The work of the clean-up command is done by its global setup (leftover-cleanup.ts); the runner needs one test to run.
import { expect, it } from 'vitest';

it('went through the recorded runs', () => {
  expect(true).toBe(true);
});
