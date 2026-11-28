import { defineConfig } from 'vitest/config';

// `npm run test:integration:cleanup`: removes what interrupted integration runs left in the Stripe test account. The same output rules as the
// integration tests: names and the clean-up's own lines, never a value.
export default defineConfig({
  test: {
    include: ['test/integration/leftovers.cleanup.ts'],
    reporters: ['./test/integration/quiet-reporter.ts'],
    silent: true,
    globalSetup: ['test/integration/leftover-cleanup.ts'],
  },
});
