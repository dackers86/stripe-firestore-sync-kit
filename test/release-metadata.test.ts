import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain script with no type declarations
import { PUBLISH_CONFIG, evaluateManifest, evaluateWorkflow } from '../scripts/check-pack.mjs';
import { VERSION } from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const json = (path: string) => JSON.parse(read(path)) as Record<string, unknown>;
const pkg = json('package.json');
const manifest = evaluateManifest as (value: object) => string[];
const libraryName = pkg['name'] as string;
/** The file name `npm pack` gives the library: the scope loses its `@`, and its `/` becomes `-`. */
const tarball = `${libraryName.replace(/^@/, '').replace('/', '-')}-${String(pkg['version'])}.tgz`;

describe('version 0.0.1', () => {
  it('is the same in the manifest, the lock file, the source and the function kit', () => {
    expect(pkg['version']).toBe('0.0.1');
    expect(VERSION).toBe('0.0.1');
    const lock = json('package-lock.json') as {
      version: string;
      packages: Record<string, { version?: string }>;
    };
    expect([lock.version, lock.packages['']?.version]).toEqual(['0.0.1', '0.0.1']);
    expect(json('function-kit/package.json')['version']).toBe('0.0.1');
  });

  it('heads the changelog with the 0.0.1 entry, under the Unreleased list', () => {
    const changelog = read('CHANGELOG.md');
    const unreleased = changelog.indexOf('\n## [Unreleased]\n');
    expect(unreleased).toBeGreaterThan(0);
    expect(changelog.indexOf('\n## [0.0.1]\n\n### ')).toBeGreaterThan(unreleased);
    expect(changelog.match(/^## \[0\./gm)).toHaveLength(1);
  });

  it('is the version in the package file name the documents use', () => {
    for (const page of ['CONTRIBUTING.md']) {
      const names =
        read(page).match(/dacks_developer-stripe-firestore-sync-kit-\d+\.\d+\.\d+\.tgz/g) ?? [];
      expect(names.length, page).toBeGreaterThan(0);
      expect(new Set(names), page).toEqual(new Set([tarball]));
    }
  });
});

describe('the readme of the published package', () => {
  const readme = read('README.md');
  const install = readme.slice(readme.indexOf('## Install'), readme.indexOf('## Usage'));

  it('shows the install from the registry and says each repository path once', () => {
    expect(readme).not.toMatch(/not published|marked private|not on a registry/);
    expect(readme).not.toContain('(in the repository, not in the package) in the repository');
    expect(install).toContain(`npm install ${libraryName}`);
  });
});

describe('the pages of the package and the function kit say nothing about their own status', () => {
  it('has no status line or word about a release that is not there', () => {
    for (const page of ['README.md', 'docs/installation-guide.md', 'function-kit/README.md']) {
      expect(read(page), page).not.toMatch(/^Status: /m);
      expect(read(page), page).not.toMatch(/has no release/);
    }
    expect(read('docs/installation-guide.md')).not.toMatch(/steps were run on \d+ \w+ 20\d\d/);
  });
});

describe('the package fields', () => {
  it('are complete and pass the packaging check', () => {
    expect(manifest(pkg)).toEqual([]);
    expect(pkg['repository']).toEqual({
      type: 'git',
      url: 'git+https://github.com/dackers86/stripe-firestore-sync-kit.git',
    });
    expect(pkg['description']).not.toMatch(/test mode only|Private\./);
    expect(pkg['author']).toBeUndefined();
  });

  it('fail the packaging check when one is missing or the package is private', () => {
    for (const field of ['description', 'license', 'repository', 'homepage', 'bugs', 'keywords']) {
      expect(manifest({ ...pkg, [field]: undefined }), field).toContain(
        `the field ${field} must be set`,
      );
    }
    expect(manifest({ ...pkg, private: true })).toContain(
      'private must not be set: the library is published',
    );
  });
});

describe('only the two packages can be published, and only by the release workflow', () => {
  it('both packages are public under the next tag and no other workflow publishes', () => {
    for (const file of ['package.json', 'function-kit/package.json']) {
      expect(json(file)['private'], file).toBeUndefined();
      expect(json(file)['publishConfig'], file).toEqual(PUBLISH_CONFIG);
    }
    for (const name of readdirSync(resolve(root, '.github/workflows'))) {
      expect(
        (evaluateWorkflow as (file: string, text: string) => string[])(
          name,
          read(`.github/workflows/${name}`),
        ),
      ).toEqual([]);
    }
  });
});
