import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { readFileSync } from 'node:fs';
import { evaluateWorkflow } from '../scripts/check-pack.mjs';
import { RETIRED_NAME } from '../scripts/check-kit.mjs';
import { RELEASE_TEXT } from '../scripts/release-workflow.mjs';

const file = '.github/workflows/release.yml';
const pinned = RELEASE_TEXT.replace(/@PIN$/gm, `@${'a'.repeat(40)} # v1.2.3`);
const flow = parse(pinned);
const refused = (text, name = file) => evaluateWorkflow(name, text).length > 0;
const change = (from, to) => {
  expect(pinned).toContain(from);
  return pinned.replace(from, to);
};

describe('the one workflow that may publish', () => {
  it('is accepted as the reviewed text with every action pinned', () => {
    expect(evaluateWorkflow(file, pinned)).toEqual([]);
    expect(evaluateWorkflow('release.yml', pinned.replace(/\n/g, '\r\n'))).toEqual([]);
  });

  it('is refused under any other file name', () => {
    for (const name of [
      '.github/workflows/ci.yml',
      '.github/workflows/release.yaml',
      'publish.yml',
    ])
      expect(refused(pinned, name), name).toBe(true);
  });

  it('is refused with an action that is not pinned by a full commit hash', () => {
    expect(refused(RELEASE_TEXT)).toBe(true);
    expect(refused(pinned.replace(`@${'a'.repeat(40)} # v1.2.3`, '@v5'))).toBe(true);
    expect(refused(pinned.replace('a'.repeat(40), 'a'.repeat(12)))).toBe(true);
  });

  it.each([
    [
      'another trigger',
      '  push:\n    branches: [main]\n',
      '  push:\n    branches: [main]\n  pull_request:\n',
    ],
    ['another branch', 'branches: [main]', 'branches: [main, next]'],
    ['no switch', " && vars.RELEASE_ENABLED == 'true'", ''],
    ['another repository', "github.repository == 'dackers86/stripe-firestore-sync-kit' && ", ''],
    ['no environment', '    environment: npm-publish\n', ''],
    ['publishing without the tests', 'needs: [release, test]', 'needs: release'],
    [
      'publishing after a failure',
      '    needs: [release, test]\n    if: needs',
      '    needs: [release, test]\n    if: always() && needs',
    ],
    ['a skipped test run', '      - run: npm run ci\n', '      - run: npm run ci || true\n'],
    [
      'a stored token',
      '      - run: npm publish',
      '      - env:\n          NODE_AUTH_TOKEN: x\n        run: npm publish',
    ],
    [
      'an extra step with the identity token',
      '      - run: npm publish',
      '      - run: npm ci\n      - run: npm publish',
    ],
    ['a second publish', '      - run: npm pack --ignore-scripts\n', '      - run: npm publish\n'],
    [
      'wider default rights',
      'permissions:\n  contents: read\n\nconcurrency',
      'permissions: write-all\n\nconcurrency',
    ],
  ])('is refused with %s', (_name, from, to) => {
    expect(refused(change(from, to))).toBe(true);
  });

  it('packs the one package with its shrinkwrap, in the job that ran the checks', () => {
    const runs = flow.jobs.test.steps.map((step) => step.run).filter(Boolean);
    expect(runs.slice(-2)).toEqual(['npm run kit:shrinkwrap', 'npm pack --ignore-scripts']);
  });

  it('never names the former kit package or its folder', () => {
    expect(RELEASE_TEXT).not.toContain(RETIRED_NAME);
    expect(RELEASE_TEXT).not.toContain(RETIRED_NAME.slice(1).replace('/', '-'));
    expect(RELEASE_TEXT).not.toMatch(/function-kit/);
  });

  it('starts on pushes to main only, and is off unless the repository variable switches it on', () => {
    expect(flow.on).toEqual({ push: { branches: ['main'] } });
    expect(flow.jobs.release.if).toContain("vars.RELEASE_ENABLED == 'true'");
    expect(flow.jobs.test.needs).toBe('release');
    expect(flow.jobs.publish.needs).toEqual(['release', 'test']);
  });

  it('gives the identity token to the publish job only, which publishes the one package and checks out nothing', () => {
    expect(flow.permissions).toEqual({ contents: 'read' });
    expect(flow.jobs.publish.permissions['id-token']).toBe('write');
    expect(flow.jobs.release.permissions['id-token']).toBeUndefined();
    expect(flow.jobs.test.permissions).toBeUndefined();
    const steps = flow.jobs.publish.steps;
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      'npm publish ./dacks_developer-stripe-firestore-sync-kit-*.tgz --access public',
    ]);
    expect(steps.some((step) => String(step.uses).startsWith('actions/checkout@'))).toBe(false);
    expect(pinned).not.toMatch(/secrets\./);
  });

  it('has a release configuration that moves every place the version is written', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const config = JSON.parse(read('release-please-config.json')).packages['.'];
    expect(config['extra-files'].map((entry) => entry.path)).toEqual(['src/index.ts']);
    expect(read('src/index.ts')).toContain('// x-release-please-version');
    const version = JSON.parse(read('package.json')).version;
    expect(JSON.parse(read('.release-please-manifest.json'))).toEqual({ '.': version });
  });

  it('takes the next version from the commit history', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const config = JSON.parse(read('release-please-config.json')).packages['.'];
    const version = JSON.parse(read('package.json')).version;
    expect(config).not.toHaveProperty('release-as');
    expect(JSON.parse(read('.release-please-manifest.json'))['.']).toBe(version);
  });

  // Both options are documented in release-please's docs/manifest-releaser.md:
  // https://github.com/googleapis/release-please/blob/818e766791348adde830353b4f518a635a391ff7/docs/manifest-releaser.md
  it('keeps a feature on a patch bump before 1.0.0, so leaving 0.0.x is a deliberate choice', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const config = JSON.parse(read('release-please-config.json')).packages['.'];
    expect(config['bump-patch-for-minor-pre-major']).toBe(true);
    expect(config['bump-minor-pre-major']).toBe(true);
  });
});
