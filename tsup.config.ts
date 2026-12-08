import { defineConfig } from 'tsup';

// The package's two entries: `index` is the library (`./lib`), `main` the functions of the kit (`.`). The functions import the library by
// its public `./lib` name, so both entries load the same library code.
const library = /^@dacks_developer\/stripe-firestore-sync-kit(\/|$)/;

export default defineConfig([
  {
    entry: { index: 'src/index.ts', main: 'src/main.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    clean: true,
    sourcemap: false,
    target: 'node20',
    outDir: 'dist',
    external: [library, 'stripe', /^firebase-(admin|functions)(\/|$)/],
  },
  // The function kit: its own entry, with the library and every other package left as an import.
  {
    entry: ['src/kit/index.ts'],
    format: ['esm'],
    dts: true,
    clean: true,
    sourcemap: false,
    target: 'node22',
    outDir: 'function-kit/lib',
    external: [library, 'stripe', /^firebase-(admin|functions)(\/|$)/],
  },
]);
