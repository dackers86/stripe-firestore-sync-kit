import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const here = import.meta.dirname;
const json = (path: string) =>
  JSON.parse(readFileSync(join(here, path), 'utf8')) as Record<string, unknown>;
const kit = json('../package.json');
const library = json('../../package.json');

describe('function kit package', () => {
  it('cannot be published and names an exact Node engine', () => {
    expect(kit['private']).toBe(true);
    expect(kit['engines']).toEqual({ node: '22' });
    expect(kit['main']).toBe('lib/index.js');
    expect(kit['types']).toBe('lib/index.d.ts');
    expect(kit['exports']).toEqual({
      '.': { types: './lib/index.d.ts', default: './lib/index.js' },
      './package.json': './package.json',
      './rules/firestore.rules': './rules/firestore.rules',
    });
    expect(kit['files']).toEqual(['lib', 'rules', 'README.md']);
  });

  it('depends on the library of this repository by path, never from a registry, and on its ranges', () => {
    const dependencies = kit['dependencies'] as Record<string, string>;
    expect(dependencies[library['name'] as string]).toBe('file:..');
    expect(dependencies['firebase-admin']).toBe('^14.2.0');
    expect(dependencies['firebase-functions']).toBe('^7.4.0');
    expect(kit['peerDependencies']).toEqual({
      'firebase-functions': dependencies['firebase-functions'],
    });
    expect(dependencies['stripe']).toBe(
      (library['peerDependencies'] as Record<string, string>)['stripe'],
    );
  });

  it('imports the library by its public name only', () => {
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
      const source = readFileSync(join(here, '../src', file), 'utf8');
      expect(source).not.toMatch(/from '\.\.\/\.\.\/|from '[^']*\/src\//);
    }
  });
});
