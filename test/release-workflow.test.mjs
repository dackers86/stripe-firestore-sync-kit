import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { evaluateWorkflow } from '../scripts/check-pack.mjs';
import { RETIRED_NAME } from '../scripts/check-kit.mjs';
import { RELEASE_TEXT } from '../scripts/release-workflow.mjs';

const file = '.github/workflows/release.yml';
const pinned = RELEASE_TEXT.replace(/@PIN$/gm, `@${'a'.repeat(40)} # v1.2.3`);
const flow = parse(pinned);
const DEPLOYED_GATE = [
  '[[ "$DEPLOYED" =~ ^[0-9a-f]{64}$ ]] || { echo "::error::no deployed run is recorded as passed for this package: give the sha256 of its uncompressed tar"; exit 1; }',
  'actual="$(gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum | cut -d \' \' -f 1)"',
  'test "$actual" = "$DEPLOYED" || { echo "::error::the uncompressed tar of this package has sha256 $actual, not $DEPLOYED, the one a deployed run passed for"; exit 1; }',
  '',
].join('\n');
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
      'a release without an explicit tag',
      ' --access public --provenance --tag latest\n',
      ' --access public\n',
    ],
    [
      'a release that leaves next behind',
      '      - env:\n          VERSION: ${{ needs.release.outputs.version }}\n        run: npm dist-tag add',
      '      - if: false\n        env:\n          VERSION: ${{ needs.release.outputs.version }}\n        run: npm dist-tag add',
    ],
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

  it('starts on pushes to main or by hand, and releases from main only when the repository variable switches it on', () => {
    expect(Object.keys(flow.on)).toEqual(['push', 'workflow_dispatch']);
    expect(flow.on.push).toEqual({ branches: ['main'] });
    expect(flow.jobs.release.if).toMatch(/^github\.event_name == 'push' && /);
    expect(flow.jobs.release.if).toContain("vars.RELEASE_ENABLED == 'true'");
    expect(flow.jobs.test.needs).toBe('release');
    expect(flow.jobs.publish.needs).toEqual(['release', 'test']);
  });

  it('gives the identity token to the publish job only, which publishes the one package and checks out nothing', () => {
    expect(flow.permissions).toEqual({ contents: 'read' });
    expect(flow.jobs.publish.permissions['id-token']).toBe('write');
    expect(flow.jobs.release.permissions['id-token']).toBeUndefined();
    expect(flow.jobs.test.permissions).toBeUndefined();
    expect(flow.jobs['tag-build'].permissions).toBeUndefined();
    const withToken = Object.keys(flow.jobs).filter(
      (job) => flow.jobs[job].permissions?.['id-token'],
    );
    expect(withToken).toEqual(['publish', 'tag-publish']);
    const steps = flow.jobs.publish.steps;
    expect(steps.map((step) => step.run).filter(Boolean)).toEqual([
      DEPLOYED_GATE,
      'npm install --global --ignore-scripts npm@11.21.3',
      'npm publish ./dacks_developer-stripe-firestore-sync-kit-*.tgz --access public --provenance --tag latest',
      'npm dist-tag add "@dacks_developer/stripe-firestore-sync-kit@$VERSION" next',
    ]);
    expect(steps.some((step) => String(step.uses).startsWith('actions/checkout@'))).toBe(false);
    expect(pinned).not.toMatch(/secrets\./);
  });

  it('publishes a release under latest and then moves next to the same version, with the npm of the by-hand path', () => {
    expect(flow.jobs.release.outputs.version).toBe('${{ steps.release.outputs.version }}');
    const steps = flow.jobs.publish.steps;
    const tagStep = steps.find((step) => step.run?.startsWith('npm dist-tag'));
    expect(tagStep).toMatchObject({ env: { VERSION: '${{ needs.release.outputs.version }}' } });
    expect(steps.indexOf(tagStep)).toBeGreaterThan(
      steps.findIndex((step) => step.run?.startsWith('npm publish')),
    );
    const pins = (job) =>
      flow.jobs[job].steps.map((step) => step.run).filter((run) => run?.startsWith('npm install'));
    expect(pins('publish')).toEqual(pins('tag-publish'));
    expect(pins('publish')).toEqual(['npm install --global --ignore-scripts npm@11.21.3']);
  });

  it('names an npm tag on every publish line, in both paths', () => {
    const publishes = Object.values(flow.jobs)
      .flatMap((job) => job.steps.map((step) => step.run))
      .filter((run) => /\bnpm publish\b/.test(run ?? ''));
    expect(publishes).toHaveLength(2);
    for (const run of publishes) expect(run).toMatch(/ --tag (latest|"\$DIST_TAG")(\s|$)/);
  });

  it('has a release configuration that moves every place the version is written', () => {
    const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
    const config = JSON.parse(read('release-please-config.json')).packages['.'];
    expect(config['extra-files'].map((entry) => entry.path)).toEqual(['src/index.ts']);
    expect(read('src/index.ts')).toContain('// x-release-please-version');
    const version = JSON.parse(read('package.json')).version;
    expect(JSON.parse(read('.release-please-manifest.json'))).toEqual({
      '.': version,
    });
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

describe('the release of an existing tag, started by hand', () => {
  const build = flow.jobs['tag-build'];
  const publish = flow.jobs['tag-publish'];
  const inputs = flow.on.workflow_dispatch.inputs;
  const tarball = 'dacks_developer-stripe-firestore-sync-kit-';
  const GATE = [
    `sum="$(gzip -dc "${tarball}$VERSION.tgz" | sha256sum)"`,
    'actual="${sum%% *}"',
    'test "$actual" = "$EXPECTED" || { echo "::error::sha256 is $actual, expected $EXPECTED"; exit 1; }',
    '',
  ].join('\n');
  /** -> the exit status of a step's script under `bash -e`, the shell a step gets by default, run in `dir` with `env`. */
  const runStep = (script, env, dir) => {
    try {
      execFileSync('bash', ['-e', '-c', script], {
        cwd: dir,
        env: { PATH: process.env.PATH, ...env },
        stdio: 'ignore',
      });
      return 0;
    } catch (error) {
      return error.status;
    }
  };
  /** -> the argument lines a step passed to npm, with a stand-in `npm` that records them (and prints `printed`) in `dir`. */
  const npmCalls = (script, env, dir, printed = '') => {
    const log = join(dir, 'npm-calls');
    writeFileSync(log, '');
    writeFileSync(join(dir, 'npm'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n${printed}\n`);
    chmodSync(join(dir, 'npm'), 0o755);
    const status = runStep(script, { ...env, PATH: `${dir}:${process.env.PATH}` }, dir);
    return { status, calls: readFileSync(log, 'utf8').split('\n').filter(Boolean) };
  };
  const withDir = (body) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-tag-'));
    try {
      return body(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('asks for the tag and the expected sha256, and publishes only when asked', () => {
    expect(inputs.tag).toMatchObject({ required: true, type: 'string' });
    expect(inputs.expected_sha256).toMatchObject({
      required: true,
      type: 'string',
    });
    expect(inputs.publish).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.verbose).toMatchObject({ type: 'boolean', default: false });
    expect(inputs.dist_tag).toMatchObject({
      type: 'choice',
      options: ['latest', 'next'],
      default: 'latest',
    });
  });

  it('runs only when started by hand from main in this repository', () => {
    expect(build.if).toBe(
      "github.event_name == 'workflow_dispatch' && github.repository == 'dackers86/stripe-firestore-sync-kit' && github.ref == 'refs/heads/main'",
    );
  });

  it('takes only a v0 version tag and a sha256 of 64 hex digits, and passes them to the shell through the environment', () => {
    const step = build.steps.find((s) => s.id === 'tag');
    expect(step.run).not.toContain('${{');
    const sha = 'a'.repeat(64);
    withDir((dir) => {
      const out = join(dir, 'output');
      writeFileSync(out, '');
      const check = (TAG, EXPECTED = sha) =>
        runStep(step.run, { TAG, EXPECTED, GITHUB_OUTPUT: out }, dir);
      for (const tag of ['v0.0.2', 'v0.12.30']) expect(check(tag), tag).toBe(0);
      expect(readFileSync(out, 'utf8')).toBe('version=0.0.2\nversion=0.12.30\n');
      for (const tag of [
        '0.0.2',
        'v1.0.0',
        'v0.0',
        'v0.0.2-rc.1',
        'v0.0.2 ',
        'v0.0.2;id',
        'main',
        '',
      ])
        expect(check(tag), JSON.stringify(tag)).not.toBe(0);
      for (const bad of ['A'.repeat(64), 'a'.repeat(63), `${sha}0`, ''])
        expect(check('v0.0.2', bad), bad).not.toBe(0);
    });
  });

  it('checks out the tag without credentials, and refuses a tag that is not on main or not the package version', () => {
    const checkout = build.steps.find((s) => String(s.uses).startsWith('actions/checkout@'));
    expect(checkout.with).toEqual({
      ref: 'refs/tags/${{ inputs.tag }}',
      'fetch-depth': 0,
      'persist-credentials': false,
    });
    const verify = build.steps.find((s) => s.run?.includes('merge-base'));
    expect(verify.run).toContain('git merge-base --is-ancestor "$commit" origin/main');
    expect(verify.run).toContain(`require("./package.json").version')" = "$VERSION"`);
    expect(build.steps.indexOf(verify)).toBeLessThan(
      build.steps.findIndex((s) => s.run === 'npm ci'),
    );
  });

  it('runs the same checks as a release and packs the one package with its shrinkwrap', () => {
    const runs = (job) => job.steps.map((s) => s.run).filter((r) => r?.startsWith('npm '));
    expect(runs(build)).toEqual(runs(flow.jobs.test));
    const setup = (job) =>
      job.steps.filter((s) => /^actions\/setup-(node|java)@/.test(s.uses)).map((s) => s.with);
    expect(setup(build)).toEqual(setup(flow.jobs.test));
  });

  it('fails the build, and the publish, unless the uncompressed tar has the expected sha256', () => {
    const gates = [build.steps.at(-1), publish.steps[1]];
    for (const gate of gates) expect(gate.run).toBe(GATE);
    const hash = (data) => createHash('sha256').update(data).digest('hex');
    withDir((dir) => {
      const file = join(dir, `${tarball}0.0.2.tgz`);
      const tar = Buffer.from('package contents');
      writeFileSync(file, gzipSync(tar));
      const run = (EXPECTED, VERSION = '0.0.2') =>
        runStep(gates[0].run, { EXPECTED, VERSION }, dir);
      expect(run(hash(tar))).toBe(0);
      expect(run(hash(readFileSync(file)))).not.toBe(0);
      expect(run('0'.repeat(64))).not.toBe(0);
      expect(run(hash(tar), '0.0.3')).not.toBe(0);
      expect(run('', '0.0.3')).not.toBe(0);
      // the same tar compressed another way is the same package
      writeFileSync(file, gzipSync(tar, { level: 1 }));
      expect(run(hash(tar))).toBe(0);
      // one changed byte is another package
      writeFileSync(file, gzipSync(Buffer.from('package contentt')));
      expect(run(hash(tar))).not.toBe(0);
    });
  });

  it('prints the sha256 of the uncompressed tar, the value to pass as expected', () => {
    const printed = build.steps.find((s) => s.run?.includes('files"'));
    expect(printed.run).toContain(`gzip -dc "$file" | sha256sum`);
  });

  it('publishes only when asked, after the checked build, in the protected environment', () => {
    expect(publish.needs).toBe('tag-build');
    expect(publish.if).toBe('inputs.publish');
    expect(publish.environment).toBe('npm-publish');
    expect(publish.permissions).toEqual({
      contents: 'read',
      'id-token': 'write',
    });
    expect(publish.steps.some((s) => String(s.uses).startsWith('actions/checkout@'))).toBe(false);
    expect(publish.steps.map((s) => s.run).filter(Boolean)).toEqual([
      GATE,
      DEPLOYED_GATE,
      'npm install --global --ignore-scripts npm@11.21.3',
      `npm publish "./${tarball}$VERSION.tgz" --access public --provenance --tag "$DIST_TAG" \${VERBOSE:+--loglevel verbose}`,
      'npm dist-tag add "@dacks_developer/stripe-firestore-sync-kit@$VERSION" next ${VERBOSE:+--loglevel verbose}',
    ]);
  });

  it('always publishes under the npm tag the dist_tag input names', () => {
    const publishes = Object.values(flow.jobs['tag-publish'].steps).filter((s) =>
      /\bnpm publish\b/.test(s.run ?? ''),
    );
    expect(publishes).toHaveLength(1);
    for (const step of publishes) {
      expect(step.run).toContain(' --tag "$DIST_TAG"');
      expect(step).toMatchObject({ env: { DIST_TAG: '${{ inputs.dist_tag }}' } });
      expect(step.if).toBeUndefined();
    }
    withDir((dir) => {
      for (const DIST_TAG of ['latest', 'next'])
        expect(
          npmCalls(publishes[0].run, { VERSION: '0.0.2', DIST_TAG }, dir).calls,
          DIST_TAG,
        ).toEqual([`publish ./${tarball}0.0.2.tgz --access public --provenance --tag ${DIST_TAG}`]);
    });
  });

  it('moves next to the version only when it is published under latest, so next never points below latest', () => {
    const tagSteps = publish.steps.filter((s) => /\bnpm dist-tag\b/.test(s.run ?? ''));
    expect(tagSteps).toHaveLength(1);
    expect(tagSteps[0].if).toBe("inputs.dist_tag == 'latest'");
    expect(tagSteps[0].run).toMatch(
      /^npm dist-tag add "@dacks_developer\/stripe-firestore-sync-kit@\$VERSION" next /,
    );
    expect(publish.steps.indexOf(tagSteps[0])).toBeGreaterThan(
      publish.steps.findIndex((s) => s.run?.startsWith('npm publish')),
    );
  });

  it('logs the publish and dist-tag requests in detail only when verbose is asked for', () => {
    const steps = publish.steps.filter((s) => /^npm (publish|dist-tag)/.test(s.run ?? ''));
    expect(steps).toHaveLength(2);
    for (const step of steps)
      expect(step).toMatchObject({ env: { VERBOSE: "${{ inputs.verbose && 'true' || '' }}" } });
    withDir((dir) => {
      const calls = (VERBOSE) =>
        steps.map(
          (step) =>
            npmCalls(step.run, { VERSION: '0.0.2', VERBOSE, DIST_TAG: 'latest' }, dir).calls[0],
        );
      expect(calls('')).toEqual([
        `publish ./${tarball}0.0.2.tgz --access public --provenance --tag latest`,
        'dist-tag add @dacks_developer/stripe-firestore-sync-kit@0.0.2 next',
      ]);
      expect(calls('true')).toEqual([
        `publish ./${tarball}0.0.2.tgz --access public --provenance --tag latest --loglevel verbose`,
        'dist-tag add @dacks_developer/stripe-firestore-sync-kit@0.0.2 next --loglevel verbose',
      ]);
    });
  });

  it.each([
    ['publishing without the input', '    if: inputs.publish\n', ''],
    [
      'publishing outside the environment',
      '    environment: npm-publish\n    permissions:\n      contents: read\n      id-token: write\n    steps:\n      - uses: actions/download-artifact',
      '    permissions:\n      contents: read\n      id-token: write\n    steps:\n      - uses: actions/download-artifact',
    ],
    ['publishing without the build', '    needs: tag-build\n', ''],
    ['no sha256 check', 'test "$actual" = "$EXPECTED" ||', 'test "$actual" = "$EXPECTED" &&'],
    ['a build from another branch', " && github.ref == 'refs/heads/main'", ''],
    [
      'a checkout with credentials',
      'fetch-depth: 0\n          persist-credentials: false',
      'fetch-depth: 0',
    ],
    [
      'a stored token',
      '      - run: npm install --global',
      '      - env:\n          NODE_AUTH_TOKEN: x\n        run: npm install --global',
    ],
    ['an npm version that floats', 'npm@11.21.3', 'npm@latest'],
    ['a publish without an explicit tag', ' --provenance --tag "$DIST_TAG"', ' --provenance'],
    ['moving next after a publish under next', "      - if: inputs.dist_tag == 'latest'\n", ''],
  ])('is refused with %s', (_name, from, to) => {
    expect(refused(change(from, to))).toBe(true);
  });

  it('names no package or folder other than the one package', () => {
    const named = new Set(RELEASE_TEXT.match(/@?dacks_developer[/-][a-z0-9-]+/g));
    expect(named.size).toBeGreaterThan(0);
    for (const name of named)
      expect([
        '@dacks_developer/stripe-firestore-sync-kit',
        'dacks_developer-stripe-firestore-sync-kit-',
      ]).toContain(name);
    expect(RELEASE_TEXT).not.toMatch(/working-directory|--workspace|\bcd /);
    const npmRuns = Object.values(flow.jobs)
      .flatMap((job) => job.steps.map((s) => s.run))
      .filter((run) => /^npm (pack|publish)/.test(run ?? ''));
    for (const run of npmRuns)
      expect(run).toMatch(
        /^npm (pack --ignore-scripts|publish "?\.\/dacks_developer-stripe-firestore-sync-kit-)/,
      );
  });
});

describe('a publish needs a deployed run that passed for the exact package', () => {
  const tarball = 'dacks_developer-stripe-firestore-sync-kit-0.0.2.tgz';
  const gateOf = (job) => job.steps.find((s) => s.run === DEPLOYED_GATE);
  const tagPublish = flow.jobs['tag-publish'];
  const run = (dir, DEPLOYED) => {
    try {
      execFileSync('bash', ['-e', '-c', DEPLOYED_GATE], {
        cwd: dir,
        env: { PATH: process.env.PATH, VERSION: '0.0.2', DEPLOYED },
        stdio: 'pipe',
      });
      return { status: 0, message: '' };
    } catch (error) {
      return { status: error.status, message: String(error.stdout) };
    }
  };
  const withPackage = (body) => {
    const dir = mkdtempSync(join(tmpdir(), 'release-deployed-'));
    try {
      const tar = Buffer.from('package contents');
      writeFileSync(join(dir, tarball), gzipSync(tar));
      return body(dir, createHash('sha256').update(tar).digest('hex'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('is a step of both publish jobs, before npm is installed or run, with the hash taken from an input or a variable', () => {
    for (const [job, source] of [
      [flow.jobs.publish, '${{ vars.DEPLOYED_RUN_SHA256 }}'],
      [tagPublish, '${{ inputs.deployed_run_sha256 }}'],
    ]) {
      const step = gateOf(job);
      expect(step.env).toHaveProperty('DEPLOYED', source);
      const at = job.steps.indexOf(step);
      expect(at).toBeGreaterThan(-1);
      expect(at).toBeLessThan(job.steps.findIndex((s) => /^npm /.test(s.run ?? '')));
      expect(step.run).not.toContain('${{');
    }
    expect(flow.on.workflow_dispatch.inputs.deployed_run_sha256).toMatchObject({
      type: 'string',
      required: false,
    });
  });

  it('passes when the hash is that of the uncompressed tar of the package', () =>
    withPackage((dir, hash) => {
      expect(run(dir, hash).status).toBe(0);
    }));

  it('refuses, with a message, when the hash is missing, malformed or another package', () =>
    withPackage((dir, hash) => {
      for (const bad of ['', hash.toUpperCase(), hash.slice(1), `${hash}0`, '0'.repeat(64)]) {
        const result = run(dir, bad);
        expect(result.status, JSON.stringify(bad)).not.toBe(0);
      }
      expect(run(dir, '').message).toContain('no deployed run is recorded as passed');
      expect(run(dir, '0'.repeat(64)).message).toContain('the one a deployed run passed for');
    }));

  it('refuses the hash of the gzip file, which differs between machines, and a package with one changed byte', () =>
    withPackage((dir, hash) => {
      const file = join(dir, tarball);
      const gzipHash = createHash('sha256').update(readFileSync(file)).digest('hex');
      expect(run(dir, gzipHash).status).not.toBe(0);
      writeFileSync(file, gzipSync(Buffer.from('package contentt')));
      expect(run(dir, hash).status).not.toBe(0);
    }));

  it.each([
    [
      'a by-hand publish that skips the deployed-run check',
      '          DEPLOYED: ${{ inputs.deployed_run_sha256 }}\n          VERSION: ${{ needs.tag-build.outputs.version }}\n        run: |\n          [[',
      '          DEPLOYED: ${{ inputs.deployed_run_sha256 }}\n          VERSION: ${{ needs.tag-build.outputs.version }}\n        run: |\n          [[ -z "$DEPLOYED" ]] ||',
    ],
    [
      'a release publish that skips the deployed-run check',
      '          DEPLOYED: ${{ vars.DEPLOYED_RUN_SHA256 }}',
      '          DEPLOYED: ${{ vars.DEPLOYED_RUN_SHA256 || inputs.deployed_run_sha256 }}',
    ],
    [
      'a deployed-run check that compares the gzip file',
      'gzip -dc "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz" | sha256sum',
      'sha256sum "dacks_developer-stripe-firestore-sync-kit-$VERSION.tgz"',
    ],
  ])('is refused with %s', (_name, from, to) => {
    expect(refused(change(from, to))).toBe(true);
  });
});
