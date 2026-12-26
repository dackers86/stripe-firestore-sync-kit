import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>;
};

describe('the installation guide names the dependency floors of package.json', () => {
  for (const name of ['firebase-admin', 'firebase-functions']) {
    it(`states the lowest ${name} version the package asks for`, () => {
      const floor = /(\d+\.\d+\.\d+)/.exec(pkg.dependencies[name] ?? '')?.[1];
      expect(floor).toBeDefined();
      expect(guide).toContain(`\`${name}\` ${floor ?? ''} or later`);
    });
  }

  it('states the lowest stripe version the package asks for', () => {
    const floor = /(\d+\.\d+\.\d+)/.exec(pkg.dependencies['stripe'] ?? '')?.[1];
    expect(floor).toBeDefined();
    expect(guide).toContain(`\`stripe\` ${floor ?? ''} or later`);
  });
});
