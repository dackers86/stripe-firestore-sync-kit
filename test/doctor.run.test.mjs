import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryEventStore, createWebhookHandler } from '../src/index.js';
import { runDoctor } from '../scripts/doctor.mjs';

// Fake values only. They are assembled from parts so no scanner mistakes them for real ones.
const SECRET = ['whsec', 'doctortest', 'abcdefghijklmnop'].join('_');
const KEY = ['sk', 'test', 'abcdefghijklmnopqrstuvwx'].join('_');
const LIVE = ['sk', 'live', 'abcdefghijklmnopqrstuvwx'].join('_');
const factory = { createWebhookHandler, createMemoryEventStore };
const everything = () => true;
const JAVA = { JAVA_HOME: '/opt/jdk' };

describe('runDoctor', () => {
  const base = (over = {}) => ({
    env: { SMOKE_WEBHOOK_SECRET: SECRET, STRIPE_TEST_SECRET_KEY: KEY, ...JAVA },
    version: 'v22.4.1',
    root: '/p',
    exists: everything,
    readFile: (p) =>
      p.endsWith('firebase.json')
        ? JSON.stringify({ emulators: { firestore: { port: 8187 } } })
        : JSON.stringify({ name: 'x' }),
    connect: () => Promise.resolve(true),
    factory,
    argv: [],
    ...over,
  });
  const run = async (over) => {
    const lines = [];
    const code = await runDoctor({ ...base(over), out: (l) => lines.push(l) });
    return { code, text: lines.join('\n'), lines };
  };

  it('a complete setup passes every check and exits 0', async () => {
    const { code, lines } = await run();
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith('FAIL'))).toEqual([]);
    expect(lines.at(-1)).toMatch(/^doctor: 9 ok, 0 failed, 0 skipped$/);
  });

  it('prints one line per check, in a fixed order', async () => {
    const { lines } = await run();
    const names = lines.slice(0, -1).map((l) => l.split(' ')[1]);
    expect(names).toEqual([
      'node',
      'tools',
      'build',
      'config',
      'java',
      'api_key',
      'webhook_secret',
      'firestore_host',
      'quickstart',
    ]);
  });

  const broken = [
    ['node', { version: 'v20.19.0' }, /Install Node\.js 22 or later/],
    ['tools', { exists: (p) => !p.includes('.bin') }, /Run: npm ci/],
    ['build', { exists: (p) => !p.includes('dist') }, /Run: npm run build/],
    ['config', { readFile: () => '{oops' }, /valid JSON/],
    [
      'java',
      {
        env: { SMOKE_WEBHOOK_SECRET: SECRET, STRIPE_TEST_SECRET_KEY: KEY },
        exists: (p) => !p.includes('openjdk'),
      },
      /Set JAVA_HOME/,
    ],
    [
      'api_key',
      { env: { SMOKE_WEBHOOK_SECRET: SECRET, ...JAVA } },
      /export STRIPE_TEST_SECRET_KEY/,
    ],
    [
      'webhook_secret',
      { env: { STRIPE_TEST_SECRET_KEY: KEY, ...JAVA } },
      /stripe listen --print-secret/,
    ],
    [
      'firestore_host',
      {
        env: {
          SMOKE_WEBHOOK_SECRET: SECRET,
          STRIPE_TEST_SECRET_KEY: KEY,
          ...JAVA,
          FIRESTORE_EMULATOR_HOST: '127.0.0.1:8187',
        },
        connect: () => Promise.resolve(false),
      },
      /Start the Firestore emulator/,
    ],
  ];
  for (const [name, over, step] of broken) {
    it(`a broken ${name} prints FAIL, one next step, and exits 1`, async () => {
      const { code, lines } = await run(over);
      expect(code).toBe(1);
      const fail = lines.filter((l) => l.startsWith('FAIL'));
      expect(fail.length).toBeGreaterThanOrEqual(1);
      const mine = lines.find((l) => l.startsWith(`FAIL ${name} `));
      expect(mine, lines.join('\n')).toBeDefined();
      expect(mine).toMatch(step);
      expect(mine).toMatch(/Next: /);
      expect(mine.split('\n')).toHaveLength(1);
      expect(lines.at(-1)).toMatch(/failed/);
    });
  }

  it('no check can pass or fail silently: every line starts with ok, FAIL or skip', async () => {
    const { lines } = await run({ version: 'v18.0.0', env: {} });
    for (const l of lines.slice(0, -1)) expect(l).toMatch(/^(ok|FAIL|skip) /);
  });

  it('--no-integration skips java, the key and the emulator host, and still checks the rest', async () => {
    const { code, lines } = await run({
      argv: ['--no-integration'],
      env: { SMOKE_WEBHOOK_SECRET: SECRET },
    });
    expect(code).toBe(0);
    expect(lines.filter((l) => l.startsWith('skip')).map((l) => l.split(' ')[1])).toEqual([
      'java',
      'api_key',
      'firestore_host',
    ]);
    expect(lines.at(-1)).toMatch(/^doctor: 6 ok, 0 failed, 3 skipped$/);
    const bad = await run({ argv: ['--no-integration'], env: {} });
    expect(bad.code).toBe(1);
  });

  it('skips the quickstart (and says why) when the build is missing, so one problem is one failure', async () => {
    const { lines } = await run({ exists: (p) => !p.includes('dist') });
    expect(lines.find((l) => l.startsWith('skip quickstart'))).toMatch(/build is missing/);
    expect(lines.filter((l) => l.startsWith('FAIL')).map((l) => l.split(' ')[1])).toEqual([
      'build',
    ]);
  });

  it('no output line contains a value of the environment, in a working or a broken setup', async () => {
    const values = [SECRET, KEY, LIVE, '/opt/private-java-home', '10.9.8.7:1234'];
    for (const over of [
      {},
      {
        env: {
          SMOKE_WEBHOOK_SECRET: SECRET,
          STRIPE_TEST_SECRET_KEY: LIVE,
          JAVA_HOME: '/opt/private-java-home',
        },
      },
      {
        env: {
          SMOKE_WEBHOOK_SECRET: KEY,
          STRIPE_TEST_SECRET_KEY: SECRET,
          FIRESTORE_EMULATOR_HOST: '10.9.8.7:1234',
        },
        connect: () => Promise.resolve(false),
      },
      { env: { SMOKE_WEBHOOK_SECRET: ` ${SECRET}`, STRIPE_TEST_SECRET_KEY: ` ${KEY}` } },
    ]) {
      const { text } = await run(over);
      for (const v of values) expect(text).not.toContain(v);
    }
  });

  it('a check that throws becomes a FAIL line of its own and the others still run', async () => {
    const { code, lines } = await run({
      exists: () => {
        throw new Error('boom');
      },
    });
    expect(code).toBe(1);
    expect(lines.find((l) => l.startsWith('FAIL tools '))).toMatch(
      /could not be checked.*Next: Run the doctor again/,
    );
    expect(lines.some((l) => l.startsWith('ok node '))).toBe(true);
  });
  it('an error thrown inside a check is a FAIL line, not a crash, and carries no message text', async () => {
    const { code, text } = await run({
      readFile: () => {
        throw new Error(`secret ${SECRET}`);
      },
    });
    expect(code).toBe(1);
    expect(text).not.toContain(SECRET);
    expect(text).toMatch(/FAIL config /);
  });
});

describe('npm run doctor on a real folder', () => {
  const dirs = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const script = fileURLToPath(new URL('../scripts/doctor.mjs', import.meta.url));
  function project({ firebase = true } = {}) {
    const d = mkdtempSync(join(tmpdir(), 'doctor-'));
    dirs.push(d);
    writeFileSync(join(d, 'package.json'), JSON.stringify({ name: 'x' }));
    if (firebase)
      writeFileSync(
        join(d, 'firebase.json'),
        JSON.stringify({ emulators: { firestore: { port: 8187 } } }),
      );
    return d;
  }
  const exec = (root, env, args = []) =>
    spawnSync(process.execPath, [script, '--root', root, ...args], {
      env: { PATH: process.env['PATH'] ?? '', ...env },
      encoding: 'utf8',
    });

  it('a deliberately broken setup prints the right steps, exits 1 and shows no secret', () => {
    const root = project({ firebase: false });
    const r = exec(root, { SMOKE_WEBHOOK_SECRET: SECRET, STRIPE_TEST_SECRET_KEY: LIVE });
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/FAIL tools .*Next: Run: npm ci/);
    expect(r.stdout).toMatch(/FAIL build .*Next: Run: npm run build/);
    expect(r.stdout).toMatch(/FAIL config .*firebase\.json/);
    expect(r.stdout).toMatch(/FAIL api_key .*live-mode/);
    expect(r.stdout).toMatch(/skip quickstart/);
    for (const v of [SECRET, LIVE]) {
      expect(r.stdout).not.toContain(v);
      expect(r.stderr).not.toContain(v);
    }
  });

  it('a folder with its build and tools passes the file checks (the folder layout is the only input)', () => {
    const root = project();
    mkdirSync(join(root, 'dist'));
    writeFileSync(join(root, 'dist', 'index.js'), 'export {};\n');
    mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '.bin', 'firebase'), '');
    const r = exec(root, { SMOKE_WEBHOOK_SECRET: SECRET }, ['--no-integration']);
    expect(r.stdout).toMatch(/^ok node /m);
    expect(r.stdout).toMatch(/^ok tools /m);
    expect(r.stdout).toMatch(/^ok build /m);
    expect(r.stdout).toMatch(/^ok config /m);
    expect(r.stdout).toMatch(/^ok webhook_secret /m);
  });

  it('refuses an unknown option with exit 2 and does nothing else', () => {
    const r = exec(project(), {}, ['--bogus']);
    expect(r.status).toBe(2);
    expect(r.stdout).toMatch(/^usage: /);
  });
});
