import { defineConfig } from 'vitest/config';

// The tests in test/emulator need the Firestore emulator: `npm run test:emulator` starts it and runs this configuration.
export default defineConfig({
  test: { include: ['test/emulator/**/*.test.ts'], testTimeout: 20_000 },
});
