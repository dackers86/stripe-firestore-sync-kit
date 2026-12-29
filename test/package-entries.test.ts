import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';

const manifest = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;

const FUNCTIONS = ['createCheckoutSession', 'createPortalSession', 'stripeWebhook'];

describe('the entries of the package', () => {
  it('makes the functions of the kit the main entry and the library ./lib, for ESM and CommonJS', () => {
    expect(manifest['main']).toBe('./dist/main.cjs');
    expect(manifest['module']).toBe('./dist/main.js');
    expect(manifest['types']).toBe('./dist/main.d.ts');
    const entry = (name: string) => ({
      import: { types: `./dist/${name}.d.ts`, default: `./dist/${name}.js` },
      require: { types: `./dist/${name}.d.cts`, default: `./dist/${name}.cjs` },
    });
    const exports = manifest['exports'] as Record<string, unknown>;
    expect(exports['.']).toEqual(entry('main'));
    expect(exports['./lib']).toEqual(entry('index'));
  });

  it('loads the library without declaring a setting or a function, and the main entry with the three functions', async () => {
    vi.resetModules();
    const params = await import('firebase-functions/params');
    const library = (await import('../src/index.js')) as Record<string, unknown>;
    expect(params.declaredParams).toEqual([]);
    expect(
      Object.values(library).filter((value) => value && '__endpoint' in Object(value)),
    ).toEqual([]);
    const main = (await import('../src/main.js')) as Record<string, unknown>;
    // the optional confirm function is an empty export unless ENABLE_CONFIRM_CHECKOUT is on
    expect(Object.keys(main).sort()).toEqual(
      ['confirmCheckoutSession', 'recoverMissedEvents', ...FUNCTIONS].sort(),
    );
    expect(main['confirmCheckoutSession']).toBeUndefined();
    expect(main['recoverMissedEvents']).toBeUndefined();
    for (const name of FUNCTIONS) expect(main[name], name).toHaveProperty('__endpoint');
    expect(params.declaredParams.map((param) => param.name)).toContain('STRIPE_API_KEY');
  });

  it('names every rules file it ships in exports, so a project can reach it through the package', () => {
    const files = manifest['files'] as string[];
    const exports = manifest['exports'] as Record<string, unknown>;
    const rules = files.filter((file) => file.endsWith('.rules'));
    expect(rules).toContain('firestore.catalogue-display.rules');
    for (const file of rules) expect(exports[`./${file}`], file).toBe(`./${file}`);
  });
});
