import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// Every package that the install docs tell users to install by name must be packed and published by the release workflow.
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
const DOCS = ['README.md', 'function-kit/README.md', 'docs/installation-guide.md'];
const FOLDERS = { '.': 'package.json', './function-kit': 'function-kit/package.json' };

/** -> the scoped package names on the install lines (`npm install`, `kits:install --package`) of a document. */
export function installedNames(text) {
  const names = new Set();
  for (const line of text.split('\n'))
    if (/npm install|kits:install/.test(line))
      for (const m of line.matchAll(/@dacks_developer\/[a-z0-9-]+/g)) names.add(m[0]);
  return [...names].sort();
}

/** The file name npm pack gives a scoped package, without the version. */
const tarball = (name) => `${name.slice(1).replace('/', '-')}-`;

const flow = parse(read('.github/workflows/release.yml'));
const runs = (job) => flow.jobs[job].steps.map((step) => step.run).filter(Boolean);
const folderOf = Object.fromEntries(
  Object.entries(FOLDERS).map(([folder, manifest]) => [JSON.parse(read(manifest)).name, folder]),
);

describe('the packages the install docs name', () => {
  const named = [...new Set(DOCS.flatMap((doc) => installedNames(read(doc))))].sort();

  it('are the two packages of this repository', () => {
    expect(named).toEqual(Object.keys(folderOf).sort());
  });

  it('are each packed by the release workflow from their own folder', () => {
    for (const name of named) {
      const folder = folderOf[name];
      expect(runs('test'), name).toContain(
        folder === '.' ? 'npm pack --ignore-scripts' : `npm pack --ignore-scripts ${folder}`,
      );
    }
  });

  it('are each published by the release workflow', () => {
    for (const name of named)
      expect(
        runs('publish').some((run) => run.startsWith(`npm publish ./${tarball(name)}*.tgz`)),
        name,
      ).toBe(true);
  });

  it('are read from install lines only', () => {
    expect(
      installedNames('npm install @dacks_developer/a-b stripe\nsee @dacks_developer/c\n'),
    ).toEqual(['@dacks_developer/a-b']);
  });
});
