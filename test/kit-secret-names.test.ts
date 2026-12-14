import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// The Firebase CLI names the secrets of a kit instance. These tests ask the pinned CLI, and hold the pages to it.
const root = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const load = createRequire(import.meta.url);

interface Bound {
  key: string;
  secret: string;
}
interface Build {
  params: { type: 'secret'; name: string; resourceId?: string }[];
  endpoints: Record<string, { project: string; secretEnvironmentVariables: Bound[] }>;
}
const cli = load(resolve(root, 'node_modules/firebase-tools/lib/deploy/functions/build.js')) as {
  applyKitSecretRefPrefix(build: Build, instance: string): void;
  applyEnvSecretBindingsToBuild(build: Build, refs: Record<string, unknown>): Promise<void>;
  parseSecretRef(ref: string): unknown;
};
const { ensureValidKey } = load(
  resolve(root, 'node_modules/firebase-tools/lib/functions/secrets.js'),
) as { ensureValidKey: (key: string, options: { force: boolean }) => Promise<string> };

const NAMES = [...read('src/kit/params.ts').matchAll(/defineSecret\('([A-Z0-9_]+)'\)/g)].map(
  (match) => match[1] as string,
);

const kitBuild = (instance: string): Build => {
  const build: Build = {
    params: NAMES.map((name) => ({ type: 'secret', name })),
    endpoints: {
      webhook: {
        project: 'demo-kit',
        secretEnvironmentVariables: NAMES.map((name) => ({ key: name, secret: name })),
      },
    },
  };
  cli.applyKitSecretRefPrefix(build, instance);
  return build;
};
const secretsOf = (build: Build): Record<string, string> =>
  Object.fromEntries(
    (build.endpoints['webhook']?.secretEnvironmentVariables ?? []).map((v) => [v.key, v.secret]),
  );

describe('the secrets of a kit instance, as the pinned Firebase CLI names them', () => {
  it('gives each instance its own names and the code the same variables', () => {
    expect(NAMES).toEqual(['STRIPE_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'ERASED_MARK_KEY']);
    for (const instance of ['stripe', 'shop'])
      expect(secretsOf(kitBuild(instance))).toEqual(
        Object.fromEntries(NAMES.map((name) => [name, `kit-${instance}-${name}`])),
      );
  });

  it('reads another secret where the instance binds one', async () => {
    const build = kitBuild('shop');
    await cli.applyEnvSecretBindingsToBuild(build, {
      STRIPE_WEBHOOK_SECRET: cli.parseSecretRef('SHOP_STRIPE_WEBHOOK_SECRET'),
    });
    expect(secretsOf(build)).toMatchObject({
      STRIPE_WEBHOOK_SECRET: 'SHOP_STRIPE_WEBHOOK_SECRET',
      STRIPE_API_KEY: 'kit-shop-STRIPE_API_KEY',
    });
  });

  it('cannot set a prefixed name with functions:secrets:set', async () => {
    await expect(ensureValidKey('kit-shop-STRIPE_API_KEY', { force: true })).rejects.toThrow(
      'UPPER_SNAKE_CASE',
    );
  });
});

describe('the pages about the secrets of a kit instance', () => {
  const setup = read('docs/function-kit-setup.md');
  const kit = read('docs/function-kit.md');
  const cleanup = read('okf/playbooks/uninstall-and-clean-up.md');

  it('names the secrets an install creates and how to choose other names', () => {
    for (const name of NAMES) {
      expect(setup).toContain(`kit-<instance>-${name}`);
      expect(setup).toContain(`FIREBASE_SECRET_REF_${name}=`);
    }
    expect(setup).not.toContain('cannot rename');
    expect(setup).toContain('KIT_STRIPE_STRIPE_API_KEY');
  });

  it('never tells a reader to set or destroy a plain name for the kit', () => {
    const plain = new RegExp(`functions:secrets:(set|destroy) (${NAMES.join('|')})\\b`);
    for (const page of [setup, kit]) expect(page).not.toMatch(plain);
  });

  it('removes only the secrets of the instance on uninstall', () => {
    for (const name of NAMES)
      expect(kit).toContain(`firebase functions:secrets:destroy kit-<instance>-${name}`);
    expect(cleanup).toContain('kit-<instance>-');
  });

  it('says when destroying a version also deletes the secret', () => {
    for (const page of [kit, cleanup]) {
      expect(page).toMatch(/no enabled version[^.]*deletes the secret/);
      expect(page).not.toMatch(/latest version only|destroys only the version/);
    }
  });
});
