import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // The function kit imports the library by its public name; its tests run against the library's source.
    alias: [
      {
        find: /^@dacks_developer\/stripe-firestore-sync-kit$/,
        replacement: fileURLToPath(new URL('./src/index.ts', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['test/**/*.test.{ts,mjs}', 'function-kit/test/**/*.test.ts'],
    exclude: [
      '**/node_modules/**',
      '**/.stryker-tmp/**',
      'test/emulator/**',
      'test/integration/**',
    ],
    // The test results are also written as JUnit XML, next to the coverage reports (the folder is not committed).
    reporters: ['default', ['junit', { outputFile: 'coverage/junit.xml' }]],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts', 'function-kit/src/**/*.ts'],
      reporter: ['text', 'text-summary', 'json-summary'],
      // A run below any of these exits with a failure: 90 percent overall on all four measures, and no single file below 60 on any of them.
      thresholds: {
        statements: 90,
        branches: 90,
        functions: 90,
        lines: 90,
        perFile: { statements: 60, branches: 60, functions: 60, lines: 60 },
      },
    },
  },
});
