import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = import.meta.dirname;
const json = (path: string) =>
  JSON.parse(readFileSync(join(here, path), 'utf8')) as Record<string, unknown>;
const pkg = json('../../package.json');

describe('the package of the function kit', () => {
  it('is public under the next tag, with a Node floor that the install wrapper narrows to its runtime', () => {
    expect(pkg['private']).toBeUndefined();
    expect(pkg['publishConfig']).toEqual({ access: 'public', tag: 'next' });
    expect(pkg['name']).toBe('@dacks_developer/stripe-firestore-sync-kit');
    expect(pkg['engines']).toEqual({ node: '>=22' });
    expect(pkg['files']).toContain('npm-shrinkwrap.json');
  });

  it('depends on the Firebase SDKs and stripe as a function kit does, with firebase-functions also its peer', () => {
    expect(pkg['dependencies']).toEqual({
      // a 14.x range from 14.2.0 up: a dependency update may raise the floor, never lower it or change the major
      'firebase-admin': expect.stringMatching(/^\^14\.([2-9]|[1-9]\d+)\.\d+$/) as string,
      'firebase-functions': '^7.4.1',
      stripe: '>=23.4.0 <24',
    });
    expect(pkg['peerDependencies']).toEqual({ 'firebase-functions': '^7.4.1' });
    expect(pkg['peerDependenciesMeta']).toBeUndefined();
  });

  it('says in the readme how to find, update and uninstall an instance of the kit', () => {
    const readme = readFileSync(join(here, '../../docs/function-kit.md'), 'utf8');
    for (const text of [
      'kit-<instance>-',
      'kit-stripe-createCheckoutSession',
      'firebase deploy --only functions:<instance>',
      'npm install <package>@next --save',
      'firebase functions:kits:uninstall --instance <instance>',
      'firebase functions:kits:uninstall --kit <kit>',
      'firebase functions:secrets:destroy kit-<instance>-STRIPE_API_KEY',
      'operations.md#uninstall-and-clean-up',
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
