// For checking the clean-up: with KIT_IT_FORCE_FAILURE=after-each every test fails after its own work, and with =during every wait for a document
// fails at once, in the middle of a test (see waitFor). The final clean-up check is left alone.
import { afterEach, expect } from 'vitest';

if (process.env['KIT_IT_FORCE_FAILURE'] === 'after-each') {
  afterEach(() => {
    if (expect.getState().testPath?.endsWith('zz-sweep.test.ts') === true) return;
    throw new Error('failure forced to check the clean-up');
  });
}
