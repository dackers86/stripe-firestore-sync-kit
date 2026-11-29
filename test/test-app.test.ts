import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/* The test app in test-app/: an app of its own beside the kit, outside the published package, with a guide for every function it exports. */
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;
describe('the test app', () => {
  it('is not part of the published package and adds nothing to the kit', () => {
    const pkg = json('package.json');
    for (const entry of pkg['files'] as string[]) expect(entry).not.toMatch(/^test-app/);
    expect(pkg['dependencies']).toBeUndefined();
    expect(pkg['workspaces']).toBeUndefined();
  });

  it('installs the packed kit from its own folder, as a user does', () => {
    const app = json('test-app/functions/package.json') as {
      dependencies: Record<string, string>;
    };
    expect(app.dependencies['stripe-firestore-sync-kit']).toBe(
      `file:stripe-firestore-sync-kit-${String(json('package.json')['version'])}.tgz`,
    );
  });
});
