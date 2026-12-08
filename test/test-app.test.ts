import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/* The test app in test-app/: an app of its own beside the kit, outside the published package, with a guide for every function it exports. */
const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;
const functions = [...read('test-app/functions/src/index.ts').matchAll(/export \{([^}]+)\}/g)]
  .flatMap((m) => (m[1] ?? '').split(','))
  .map((name) => name.trim());

describe('the test app', () => {
  it('is not part of the published package and adds nothing to the kit', () => {
    const pkg = json('package.json');
    for (const entry of pkg['files'] as string[]) expect(entry).not.toMatch(/^test-app/);
    expect(Object.keys(pkg['dependencies'] as object).sort()).toEqual([
      'firebase-admin',
      'firebase-functions',
      'stripe',
    ]);
    expect(pkg['workspaces']).toBeUndefined();
  });

  it('installs the packed kit from its own folder, as a user does', () => {
    const app = json('test-app/functions/package.json') as {
      dependencies: Record<string, string>;
    };
    expect(app.dependencies['@dacks_developer/stripe-firestore-sync-kit']).toBe(
      `file:dacks_developer-stripe-firestore-sync-kit-${String(json('package.json')['version'])}.tgz`,
    );
  });

  it('names each exported function in its readme', () => {
    expect(functions.length).toBe(11);
    const readme = read('test-app/README.md');
    for (const name of functions) expect(readme, name).toContain(`\`${name}\``);
  });

  it('gives a command for listing a price and for starting a task function, and the readme shows both', () => {
    const scripts = (json('test-app/package.json') as { scripts: Record<string, string> }).scripts;
    expect(scripts['price']).toBe('node test/set-prices.mjs');
    expect(scripts['task']).toBe('node test/start-task.mjs');
    const readme = read('test-app/README.md');
    expect(readme).toContain('npm run price -- ');
    expect(readme).toContain('npm run task -- backfill');
  });

  it('has a check in the guide for every documented feature', () => {
    const guide = read('test-app/TESTING.md');
    for (const feature of [
      'Webhook handler',
      'Queued endpoint and worker',
      'Event types without a handler',
      'Checkout',
      'Billing portal',
      'Mobile payment sheet',
      'Customers',
      'Payments and invoices',
      'Subscriptions and claims',
      'Refunds and disputes',
      'Entitlements',
      'Catalogue and its sync',
      'Backfill',
      "Erasing a user's data",
      'Firestore rules',
      'Function kit',
    ])
      expect(guide, feature).toMatch(new RegExp(`^\\| ${feature} +\\|`, 'm'));
  });
});
