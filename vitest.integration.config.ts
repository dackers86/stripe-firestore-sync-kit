import { defineConfig } from 'vitest/config';

// The tests in test/integration need the Firestore emulator, the Stripe CLI and a Stripe test-mode key: `npm run test:integration` checks
// them and starts the emulator. They run one at a time against the real Stripe test API, so a long timeout and no file parallelism.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    globalSetup: ['test/integration/global-cleanup.ts'],
    setupFiles: ['test/integration/force-failure.ts'],
    testTimeout: 90_000,
    hookTimeout: 90_000,
    fileParallelism: false,
  },
});
