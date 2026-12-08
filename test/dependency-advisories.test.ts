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
  it('overrides only the qs that one tool pins and the tar that two tools ask for in a version without a patch', () => {
    expect(pkg.overrides).toEqual({ tar: '8.0.5', 'typed-rest-client': { qs: '6.16.2' } });
    const lockedVersions = (name: string) =>
      new Set(
        Object.entries(locked)
          .filter(([path]) => path.endsWith(`node_modules/${name}`))
          .map(([, entry]) => entry.version),
      );
    // qs: a version already used elsewhere. tar: the 7 line has no patched release, so every copy is the one version.
    expect(lockedVersions('qs')).toEqual(new Set(['6.16.2']));
    expect(lockedVersions('tar')).toEqual(new Set(['8.0.5']));
  });

  it('records each advisory that stays, with the package that carries it', () => {
    for (const [id, name] of [
      ['GHSA-g3hv-75wg-m249', 'minimatch'],
      ['GHSA-3g3m-2fjr-6pw4', 'glob'],
      ['GHSA-w5hq-g745-h8pq', 'uuid'],
      ['GHSA-8988-4f7v-96qf', '@opentelemetry/core'],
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
    for (const name of ['minimatch', 'glob', 'uuid', '@opentelemetry/core']) {
      expect(
        shipped.filter((path) => path.endsWith(`node_modules/${name}`)),
        name,
      ).toEqual([]);
    }
  });
});
