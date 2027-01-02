import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { shrinkwrapFor } from '../scripts/kit-shrinkwrap.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const pkg = JSON.parse(read('package.json')) as {
  overrides?: unknown;
  dependencies?: Record<string, string>;
};
const locked = (
  JSON.parse(read('package-lock.json')) as { packages: Record<string, { version?: string }> }
).packages;
const record = read('okf/playbooks/run-the-tests.md');

describe('the advisories of the development tools', () => {
  it('overrides only the qs that one tool pins', () => {
    expect(pkg.overrides).toEqual({ 'typed-rest-client': { qs: '6.16.2' } });
    const lockedVersions = (name: string) =>
      new Set(
        Object.entries(locked)
          .filter(([path]) => path.endsWith(`node_modules/${name}`))
          .map(([, entry]) => entry.version),
      );
    // qs: a version already used elsewhere.
    expect(lockedVersions('qs')).toEqual(new Set(['6.16.2']));
  });

  it('locks no copy of tar, uuid or @opentelemetry/core below the version that fixes its advisories', () => {
    for (const [name, major, minor] of [
      ['tar', 8, 1],
      ['uuid', 11, 1],
      ['@opentelemetry/core', 2, 8],
    ] as const) {
      for (const [path, entry] of Object.entries(locked)) {
        if (!path.endsWith(`node_modules/${name}`)) continue;
        const [a = 0, b = 0] = (entry.version ?? '').split('.').map(Number);
        expect(a > major || (a === major && b >= minor), `${path} ${entry.version ?? ''}`).toBe(
          true,
        );
      }
    }
  });

  it('locks every 11.x copy of minimatch at a version that fixes its advisories', () => {
    const versions = Object.entries(locked)
      .filter(([path]) => path.endsWith('node_modules/minimatch'))
      .map(([, entry]) => entry.version ?? '')
      .filter((version) => version.startsWith('11.'));
    for (const version of versions) {
      expect(Number(version.split('.')[2]), version).toBeGreaterThanOrEqual(25);
    }
  });

  it('records each advisory that stays, with the package that carries it', () => {
    for (const [id, name] of [
      ['GHSA-g3hv-75wg-m249', 'minimatch'],
      ['GHSA-c859-jr93-m5j4', 'minimatch'],
      ['GHSA-3g3m-2fjr-6pw4', 'glob'],
      ['GHSA-ph72-6qx5-m2gq', 'glob'],
      ['GHSA-w4g8-mp59-hhc3', 'glob'],
    ]) {
      const line = record.split('\n').find((text) => text.includes(id ?? ''));
      expect(line, id).toContain(`\`${name ?? ''}\``);
      expect(line, id).toMatch(/development only/);
    }
  });

  it('keeps every package that carries one out of the runtime dependencies, so none of them is shipped', () => {
    const shipped = Object.keys(
      shrinkwrapFor(JSON.parse(read('package-lock.json')), JSON.parse(read('package.json')))
        .packages,
    );
    for (const name of ['minimatch', 'glob']) {
      expect(
        shipped.filter((path) => path.endsWith(`node_modules/${name}`)),
        name,
      ).toEqual([]);
    }
  });
});
