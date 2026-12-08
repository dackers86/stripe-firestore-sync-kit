// Install rehearsal (standard library only): packs the built package, installs the tarball into a scratch project, and checks that the
// library entry `./lib` imports as ESM and as CommonJS, that both expose the same names as dist/index.js, that the main entry exports
// the three functions of the kit and nothing else in both formats, and that the type declarations of `./lib` compile for an ESM and a
// CommonJS consumer. Nothing is published and nothing leaves the machine: the tarball is installed from a local file, and the packages it
// needs are linked from this repository's node_modules.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from './is-main.mjs';

/** -> [problem strings] comparing the exported names seen through ESM, through CommonJS and in the repository build. */
export function compareExports(built, esm, cjs) {
  const problems = [];
  if (built.length === 0) problems.push('the build exports nothing');
  const same = (a, b) => a.length === b.length && a.every((name, i) => name === b[i]);
  if (!same(built, esm)) problems.push(`ESM exports differ from the build: ${diff(built, esm)}`);
  if (!same(built, cjs))
    problems.push(`CommonJS exports differ from the build: ${diff(built, cjs)}`);
  return problems;
}

/** The functions of the kit, which the main entry exports and nothing else. */
const FUNCTIONS = ['createCheckoutSession', 'createPortalSession', 'stripeWebhook'];

/** -> [problem strings] for the names the main entry exports through ESM and through CommonJS. */
export function compareMain(esm, cjs) {
  const expected = FUNCTIONS.join(', ');
  return [
    ['ESM', esm],
    ['CommonJS', cjs],
  ]
    .filter(([, names]) => names.join(', ') !== expected)
    .map(
      ([format, names]) =>
        `the main entry through ${format} exports ${names.join(', ')}; expected ${expected}`,
    );
}

function diff(expected, actual) {
  const missing = expected.filter((n) => !actual.includes(n));
  const extra = actual.filter((n) => !expected.includes(n));
  return (
    [...missing.map((n) => `missing ${n}`), ...extra.map((n) => `extra ${n}`)].join(', ') ||
    'order only'
  );
}

const run = (cmd, args, cwd, env = process.env) =>
  execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const NAMES =
  'createWebhookHandler, createFirestoreEventStore, createSubscriptionHandlers, VERSION';
const TYPES = 'EventStore, WebhookConfigInput, SubscriptionStore';
const ESM_USE = `import { ${NAMES} } from '@dacks_developer/stripe-firestore-sync-kit/lib';
import type { ${TYPES} } from '@dacks_developer/stripe-firestore-sync-kit/lib';
export const version: string = VERSION;
export type Used = [typeof createWebhookHandler, typeof createFirestoreEventStore, typeof createSubscriptionHandlers, EventStore, WebhookConfigInput, SubscriptionStore];
`;
const CJS_USE = `import kit = require('@dacks_developer/stripe-firestore-sync-kit/lib');
export const version: string = kit.VERSION;
export type Used = [typeof kit.createWebhookHandler, typeof kit.createFirestoreEventStore, typeof kit.createSubscriptionHandlers, kit.EventStore, kit.WebhookConfigInput, kit.SubscriptionStore];
`;

async function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const work = mkdtempSync(join(tmpdir(), 'pack-install-'));
  try {
    const packed = JSON.parse(
      run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', work], root),
    );
    const tarball = join(work, packed[0].filename);
    const project = join(work, 'consumer');
    mkdirSync(project);
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({ name: 'consumer', private: true, type: 'module' }),
    );
    run(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        '--no-package-lock',
        '--legacy-peer-deps',
        tarball,
      ],
      project,
    );
    const modules = join(project, 'node_modules');
    for (const entry of readdirSync(join(root, 'node_modules'))) {
      if (!entry.startsWith('.') && !existsSync(join(modules, entry)))
        symlinkSync(join(root, 'node_modules', entry), join(modules, entry));
    }

    const names = (m) => Object.keys(m).sort();
    const built = names(await import(pathToFileURL(join(root, 'dist', 'index.js')).href));
    const esm = JSON.parse(
      run(
        'node',
        [
          '--input-type=module',
          '-e',
          "import * as m from '@dacks_developer/stripe-firestore-sync-kit/lib'; console.log(JSON.stringify(Object.keys(m).sort()))",
        ],
        project,
      ),
    );
    const cjs = JSON.parse(
      run(
        'node',
        [
          '-e',
          "console.log(JSON.stringify(Object.keys(require('@dacks_developer/stripe-firestore-sync-kit/lib')).sort()))",
        ],
        project,
      ),
    );
    const problems = compareExports(built, esm, cjs);
    const mainEsm = JSON.parse(
      run(
        'node',
        [
          '--input-type=module',
          '-e',
          "import * as m from '@dacks_developer/stripe-firestore-sync-kit'; console.log(JSON.stringify(Object.keys(m).sort()))",
        ],
        project,
      ),
    );
    const mainCjs = JSON.parse(
      run(
        'node',
        [
          '-e',
          "console.log(JSON.stringify(Object.keys(require('@dacks_developer/stripe-firestore-sync-kit')).sort()))",
        ],
        project,
      ),
    );
    problems.push(...compareMain(mainEsm, mainCjs));

    writeFileSync(join(project, 'use.mts'), ESM_USE);
    writeFileSync(join(project, 'use.cts'), CJS_USE);
    const tsc = join(root, 'node_modules', '.bin', 'tsc');
    const flags = [
      '--noEmit',
      '--strict',
      '--module',
      'nodenext',
      '--moduleResolution',
      'nodenext',
      '--target',
      'es2022',
      '--typeRoots',
      join(root, 'node_modules', '@types'),
      '--types',
      'node',
    ];
    for (const file of ['use.mts', 'use.cts']) {
      try {
        run(tsc, [...flags, file], project);
      } catch (error) {
        problems.push(
          `type declarations do not compile for ${file}: ${String(error.stdout ?? error.message)
            .split('\n')
            .slice(0, 3)
            .join(' ')}`,
        );
      }
    }
    for (const p of problems) console.error(p);
    console.log(
      `pack:install: ${String(built.length)} library exports through ESM and CommonJS, the three functions from the main entry, type declarations compile for both: ${problems.length ? 'FAILED' : 'ok'}`,
    );
    return problems.length ? 1 : 0;
  } catch (error) {
    console.error(
      `pack:install: ${String(error.stderr ?? error.message)
        .split('\n')
        .slice(0, 3)
        .join(' ')} (run the build first)`,
    );
    return 2;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (isMain(import.meta.url)) {
  process.exitCode = await main();
}
