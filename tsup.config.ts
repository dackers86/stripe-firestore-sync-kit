import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: false,
    target: 'node20',
    outDir: 'dist',
  },
  // The function kit: its own entry, with the library and every other package left as an import.
  {
    entry: ['function-kit/src/index.ts'],
    format: ['esm'],
    dts: true,
    clean: true,
    sourcemap: false,
    target: 'node22',
    outDir: 'function-kit/lib',
    external: [
      '@dacks_developer/stripe-firestore-sync-kit',
      'stripe',
      /^firebase-(admin|functions)(\/|$)/,
    ],
  },
]);
