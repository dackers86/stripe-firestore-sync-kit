import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = import.meta.dirname;
const json = (path: string) =>
  JSON.parse(readFileSync(join(here, path), 'utf8')) as Record<string, unknown>;
const kit = json('../../function-kit/package.json');
const library = json('../../package.json');

describe('function kit package', () => {
  it('is public under the next tag and names an exact Node engine', () => {
    expect(kit['private']).toBeUndefined();
    expect(kit['publishConfig']).toEqual({ access: 'public', tag: 'next' });
    expect(kit['name']).toBe('@dacks_developer/stripe-firestore-sync-function-kit');
    expect(kit['repository']).toEqual({
      type: 'git',
      url: (library['repository'] as { url: string }).url,
      directory: 'function-kit',
    });
    expect(kit['engines']).toEqual({ node: '22' });
    expect(kit['main']).toBe('lib/index.js');
    expect(kit['types']).toBe('lib/index.d.ts');
    expect(kit['exports']).toEqual({
      '.': { types: './lib/index.d.ts', default: './lib/index.js' },
      './package.json': './package.json',
      './rules/firestore.rules': './rules/firestore.rules',
    });
    expect(kit['files']).toEqual(['lib', 'rules', 'README.md', 'npm-shrinkwrap.json']);
  });

  it('depends on the library by its exact version, and on the ranges of its other packages', () => {
    const dependencies = kit['dependencies'] as Record<string, string>;
    expect(dependencies[library['name'] as string]).toBe(library['version']);
    expect(kit['version']).toBe(library['version']);
    expect(dependencies['firebase-admin']).toBe('^14.2.0');
    expect(dependencies['firebase-functions']).toBe('^7.4.0');
    expect(kit['peerDependencies']).toEqual({
      'firebase-functions': dependencies['firebase-functions'],
    });
    expect(dependencies['stripe']).toBe(
      (library['peerDependencies'] as Record<string, string>)['stripe'],
    );
  });

  it('says in the readme how to find, update and uninstall an instance of the kit', () => {
    const readme = readFileSync(join(here, '../../function-kit/README.md'), 'utf8');
    for (const text of [
      'kit-<instance>-',
      'kit-stripe-createCheckoutSession',
      'firebase deploy --only functions:<instance>',
      'npm update <package> --save',
      'firebase functions:kits:uninstall --instance <instance>',
      'firebase functions:kits:uninstall --kit <kit>',
      'firebase functions:secrets:destroy STRIPE_API_KEY',
      '../docs/operations.md#uninstall-and-clean-up',
    ])
      expect(readme, text).toContain(text);
  });

  it('sets no region and no global option: the region comes from the wrapper of the installer', () => {
    for (const file of readdirSync(join(here, '../../src/kit'))) {
      const source = readFileSync(join(here, '../../src/kit', file), 'utf8');
      expect(source, file).not.toMatch(/setGlobalOptions|\bregion\b|FUNCTIONS_REGION/);
    }
  });

  it('imports the library by its public name and its ./lib entry only', () => {
    for (const file of [
      'index.ts',
      'params.ts',
      'settings.ts',
      'webhook.ts',
      'wire.ts',
      'callable.ts',
      'checkout.ts',
      'portal.ts',
    ]) {
      const source = readFileSync(join(here, '../../src/kit', file), 'utf8');
      expect(source).not.toMatch(/from '\.\.\/|from '[^']*\/src\//);
      expect(source).not.toMatch(/from '@dacks_developer\/stripe-firestore-sync-kit'/);
    }
  });
});
