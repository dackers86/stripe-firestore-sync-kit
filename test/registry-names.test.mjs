// The names of the two packages must never reach a package registry from this repository's own commands. A stand-in registry on this computer records what npm sends; every
// run points npm at it alone, so nothing leaves the computer.
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { auditCopy } from '../scripts/audit.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');
const json = (path) => JSON.parse(read(path));
const NAMES = [json('package.json').name, json('function-kit/package.json').name];
const scratch = mkdtempSync(join(tmpdir(), 'registry-names-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** A registry that answers the audit with `status` (and `advisories`), knows no package, and keeps everything it was sent. */
async function standIn(status, advisories = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      let body = Buffer.concat(chunks);
      if (body[0] === 0x1f) body = gunzipSync(body);
      requests.push({ url: req.url, text: `${req.url}\n${JSON.stringify(req.headers)}\n${body}` });
      const audit = req.url.startsWith('/-/npm/v1/security/');
      res.writeHead(audit ? status : 404, { 'content-type': 'application/json' });
      res.end(JSON.stringify(audit && status === 200 ? advisories : { error: 'not found' }));
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    url: `http://127.0.0.1:${server.address().port}/`,
    requests,
    close: () => server.close(),
  };
}

/** Runs npm with the stand-in as its only registry: no user or global settings, no proxy, an empty cache. */
function npm(args, cwd, registry) {
  // npm refuses one file for both settings
  const [userconfig, globalconfig] = ['user-npmrc', 'global-npmrc'].map((name) => {
    writeFileSync(join(scratch, name), '');
    return join(scratch, name);
  });
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^(npm_|(https?|all|no)_proxy$)/i.test(name)),
  );
  Object.assign(env, {
    npm_config_registry: registry,
    npm_config_userconfig: userconfig,
    npm_config_globalconfig: globalconfig,
    npm_config_cache: mkdtempSync(join(scratch, 'cache-')),
    npm_config_update_notifier: 'false',
    npm_config_fetch_retries: '0',
  });
  return new Promise((done) => {
    const child = spawn('npm', args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (data) => (out += data));
    child.stderr.on('data', (data) => (out += data));
    child.on('close', (code) => done({ code, out }));
  });
}

const expectNoName = (requests) => {
  for (const { url, text } of requests) {
    for (const name of NAMES) expect(text, `${url} ${name}`).not.toContain(name);
  }
};

describe('npm run audit', () => {
  it.each([
    ['answers', 200, 0],
    ['fails, so npm sends its second request', 500, 1],
  ])(
    'sends neither private name when the registry %s',
    async (_name, status, code) => {
      const registry = await standIn(status);
      try {
        const result = await npm(['run', 'audit'], root, registry.url);
        expect(result.code, result.out).toBe(code);
        const urls = registry.requests.map((request) => request.url);
        expect(urls).toContain('/-/npm/v1/security/advisories/bulk');
        if (status === 500) expect(urls).toContain('/-/npm/v1/security/audits/quick');
        expectNoName(registry.requests);
      } finally {
        registry.close();
      }
    },
    90_000,
  );

  it('still fails on a high advisory, although the repository turns the automatic audit off', async () => {
    const advisory = {
      id: 1,
      url: 'https://example.com/advisory',
      title: 'made up for this test',
      severity: 'high',
      vulnerable_versions: '*',
    };
    const registry = await standIn(200, { yaml: [advisory] });
    try {
      const result = await npm(['run', 'audit'], root, registry.url);
      expect(result.out).toContain('high');
      expect(result.code, result.out).toBe(1);
    } finally {
      registry.close();
    }
  }, 90_000);

  it('hands npm a copy that holds neither name', () => {
    const copy = auditCopy(json('package.json'), json('package-lock.json'));
    for (const name of NAMES) expect(JSON.stringify(copy)).not.toContain(name);
    expect(Object.keys(copy.lock.packages).length).toBeGreaterThan(500);
    expect(() => auditCopy(json('package.json'), { packages: { x: { name: NAMES[0] } } })).toThrow(
      'private name',
    );
  });
});

describe('installing', () => {
  it.each(['.npmrc', 'function-kit/.npmrc'])(
    '%s turns the automatic audit and funding off',
    (file) => {
      expect(read(file).split('\n')).toEqual(expect.arrayContaining(['audit=false', 'fund=false']));
    },
  );

  it('resolving the folder that `kit:bundle` writes never asks for the library: it is a local file', async () => {
    const library = join(scratch, 'library');
    mkdirSync(library, { recursive: true });
    const packed = JSON.parse(
      execFileSync('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', scratch], {
        cwd: root,
        encoding: 'utf8',
      }),
    );
    const file = packed[0].filename;
    cpSync(join(root, 'function-kit', '.npmrc'), join(library, '.npmrc'));
    const manifest = json('function-kit/package.json');
    // the packed kit names the library by version; the folder replaces that with the packed file
    expect(manifest.dependencies[NAMES[0]]).toBe(json('package.json').version);
    manifest.dependencies[NAMES[0]] = `file:../${file}`;
    writeFileSync(join(library, 'package.json'), JSON.stringify(manifest));
    const registry = await standIn(200);
    try {
      await npm(['install', '--package-lock-only'], library, registry.url);
      expect(registry.requests.length).toBeGreaterThan(0);
      expectNoName(registry.requests);
    } finally {
      registry.close();
    }
  }, 90_000);

  it('every documented install of the package file turns the audit and funding off', () => {
    const lines = ['CONTRIBUTING.md', 'function-kit/README.md', 'docs/function-kit-setup.md']
      .flatMap((page) => read(page).split('\n'))
      .filter((line) => /npm\b.*\binstall\b.*\.tgz/.test(line));
    expect(lines.length).toBeGreaterThanOrEqual(1);
    for (const line of lines) expect(line).toMatch(/--no-audit --no-fund/);
  });

  it('no script or document runs the audit of npm directly', () => {
    const pages = ['README.md', 'AGENTS.md', 'CONTRIBUTING.md'];
    for (const folder of ['docs', 'okf', 'scripts']) {
      for (const name of readdirSync(join(root, folder), { recursive: true })) {
        if (/\.(md|mjs)$/.test(String(name))) pages.push(`${folder}/${String(name)}`);
      }
    }
    for (const page of pages.filter((name) => name !== 'scripts/audit.mjs')) {
      expect(read(page), page).not.toMatch(/`npm audit(?! fix)[^`]*`|'npm', \['audit'/);
    }
    expect(json('package.json').scripts.audit).toBe('node scripts/audit.mjs --audit-level=high');
  });
});
