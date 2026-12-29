// Install rehearsal (standard library only): packs the package as the release does (with its shrinkwrap and published manifest), installs
// that tarball into an empty project with `npm install --prefer-offline`, which reads the local npm cache first, so the project gets the layout a real install
// gets, and checks that the library entry `./lib` imports as ESM and as CommonJS, that both expose the same names as dist/index.js, that the
// main entry exports the three functions of the kit and nothing else in both formats, that a signed-in call of a callable gets through to the
// kit's own code and leaves the default Firebase app in the firebase-admin the app installs, and that the type declarations of `.` and of
// `./lib` compile for an ESM and a CommonJS consumer. Nothing is published. With a cache that holds the packages (`npm ci` fills it) the
// install asks the network for nothing; on a cache without package metadata, as the CI cache is, npm asks the registry for it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from './is-main.mjs';
import { writeShrinkwrap } from './kit-shrinkwrap.mjs';
import { preparePublishedManifest, shippedPackage } from './published-manifest.mjs';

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

/** The optional functions are exported as empty names unless `ENABLE_CONFIRM_CHECKOUT` or `ENABLE_SCHEDULED_BACKFILL` is `on`; an empty name deploys nothing. */
const OPTIONAL = ['confirmCheckoutSession', 'recoverMissedEvents'];
const deployedByDefault = (name) => !OPTIONAL.includes(name);

/** -> [problem strings] for the names the main entry exports through ESM and through CommonJS. */
export function compareMain(esm, cjs) {
  const expected = FUNCTIONS.join(', ');
  return [
    ['ESM', esm.filter(deployedByDefault)],
    ['CommonJS', cjs.filter(deployedByDefault)],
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

/** The settings a callable reads, in test form: the first call has a price the settings do not list, so the library refuses it at once. */
const PROBE_ENV = {
  STRIPE_API_KEY: ['sk', 'test', 'a'.repeat(24)].join('_'),
  SUBSCRIPTION_PRICE_IDS: 'price_listed',
  CHECKOUT_SUCCESS_URLS: 'https://kit.example/ok',
  CHECKOUT_CANCEL_URLS: 'https://kit.example/no',
  PORTAL_RETURN_URLS: 'https://kit.example/back',
  EVENT_RETENTION_DAYS: '30',
};

/**
 * -> [problem strings] for what the probe saw in one format: the code of a signed-out and of a signed-in call of the checkout callable, and
 * whether the firebase-admin that the project installs has the default app after them.
 */
export function probeProblems(format, probe) {
  const problems = [];
  if (probe.signedOut !== 'unauthenticated')
    problems.push(
      `${format}: a signed-out call answered ${probe.signedOut}; expected unauthenticated`,
    );
  if (probe.signedIn !== 'price_not_allowed')
    problems.push(
      `${format}: a signed-in call answered ${probe.signedIn}; expected price_not_allowed`,
    );
  if (!probe.defaultApp)
    problems.push(
      `${format}: after a signed-in call the default Firebase app is missing from the firebase-admin the app installs; the kit started it in another copy`,
    );
  return problems;
}

const PROBE_BODY = `
const code = async (request) => {
  try { await kit.createCheckoutSession.run(request); return 'none'; } catch (error) { return String(error.message); }
};
const signedOut = await code({ auth: null, data: {} });
const signedIn = await code({ auth: { uid: 'probe' }, data: { priceId: 'price_unlisted', successUrl: 'https://kit.example/ok', cancelUrl: 'https://kit.example/no' } });
const defaultApp = admin.getApps().some((app) => app.name === '[DEFAULT]');
console.log(JSON.stringify({ signedOut, signedIn, defaultApp }));
`;
const PROBE_ESM = `import * as kit from '@dacks_developer/stripe-firestore-sync-kit';
import * as admin from 'firebase-admin/app';
${PROBE_BODY}`;
const PROBE_CJS = `(async () => {
const kit = require('@dacks_developer/stripe-firestore-sync-kit');
const admin = require('firebase-admin/app');
${PROBE_BODY}})();`;

const MAIN_ESM_USE = `import { createCheckoutSession, createPortalSession, stripeWebhook } from '@dacks_developer/stripe-firestore-sync-kit';
export type Used = [typeof createCheckoutSession, typeof createPortalSession, typeof stripeWebhook];
`;
const MAIN_CJS_USE = `import main = require('@dacks_developer/stripe-firestore-sync-kit');
export type Used = [typeof main.createCheckoutSession, typeof main.createPortalSession, typeof main.stripeWebhook];
`;

async function main() {
  const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');
  const work = mkdtempSync(join(tmpdir(), 'pack-install-'));
  try {
    const { file } = shippedPackage(
      root,
      (copy) => {
        writeShrinkwrap(copy);
        preparePublishedManifest(copy);
      },
      work,
    );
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
        '--prefer-offline',
        '--no-audit',
        '--no-fund',
        '--ignore-scripts',
        join(work, file),
      ],
      project,
    );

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

    writeFileSync(join(project, 'probe.mjs'), PROBE_ESM);
    writeFileSync(join(project, 'probe.cjs'), PROBE_CJS);
    const env = { ...process.env, ...PROBE_ENV };
    for (const [format, file] of [
      ['ESM', 'probe.mjs'],
      ['CommonJS', 'probe.cjs'],
    ]) {
      try {
        const out = run('node', [file], project, env).trim().split('\n').pop();
        problems.push(...probeProblems(format, JSON.parse(out)));
      } catch (error) {
        problems.push(
          `${format}: the probe failed: ${String(error.stderr ?? error.message)
            .split('\n')
            .slice(0, 3)
            .join(' ')}`,
        );
      }
    }

    writeFileSync(join(project, 'use.mts'), ESM_USE);
    writeFileSync(join(project, 'use.cts'), CJS_USE);
    writeFileSync(join(project, 'main.mts'), MAIN_ESM_USE);
    writeFileSync(join(project, 'main.cts'), MAIN_CJS_USE);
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
    for (const file of ['use.mts', 'use.cts', 'main.mts', 'main.cts']) {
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
      `pack:install: ${String(built.length)} library exports through ESM and CommonJS, the three functions from the main entry, a signed-in callable runs on the installed layout, type declarations of . and ./lib compile for both: ${problems.length ? 'FAILED' : 'ok'}`,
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
