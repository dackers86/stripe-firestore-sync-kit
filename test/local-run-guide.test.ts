import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  files: string[];
};
const between = (from: string, to: string): string =>
  guide.slice(guide.indexOf(from), guide.indexOf(to));
const walk = between('## 8. Run it on the local emulators', '## 9. Check it');
const check = between('## 9. Check it', '\n[^stripe-keys]:');
const blocks = [...walk.matchAll(/```(\w*)\n([\s\S]*?)\n```/g)].map((m) => m[2] ?? '');
const block = (part: string): string => blocks.find((code) => code.includes(part)) ?? '';

const dir = mkdtempSync(join(tmpdir(), 'kit-local-run-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('the local walkthrough of the installation guide', () => {
  it('names the local secrets file and the parts that need a real test-mode key', () => {
    expect(walk).toContain('functions/.secret.local');
    expect(walk).toContain('**What needs a real test-mode key.**');
    expect(walk).toContain('not verified');
  });

  it('writes secrets of the right shape, and its send script is accepted by the webhook', async () => {
    mkdirSync(join(dir, 'functions'));
    execFileSync('sh', ['-c', block('printf')], { cwd: dir });
    const secrets = readFileSync(join(dir, 'functions/.secret.local'), 'utf8');
    const value = (name: string): string =>
      new RegExp(`^${name}=(.+)$`, 'm').exec(secrets)?.[1] ?? '';
    expect(kit.stripeKeyMode(value('STRIPE_KEY'))).toBe('test');

    const handle = kit.createWebhookHandler({
      endpointSecret: value('STRIPE_WEBHOOK_SECRET'),
      store: kit.createMemoryEventStore(),
    });
    const server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const rawBody = Buffer.concat(chunks);
        void handle({ method: req.method ?? '', headers: req.headers, rawBody }).then((answer) => {
          res.writeHead(answer.status).end(JSON.stringify(answer.body));
        });
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    try {
      writeFileSync(join(dir, 'send-test-event.mjs'), block('createHmac'));
      const { port } = server.address() as AddressInfo;
      const send = async (): Promise<string> =>
        (
          await promisify(execFile)(
            process.execPath,
            ['send-test-event.mjs', `http://127.0.0.1:${String(port)}/`],
            { cwd: dir },
          )
        ).stdout.trim();
      expect(await send()).toBe('200 {"received":true,"outcome":"skipped"}');
      expect(await send()).toBe('200 {"received":true,"duplicate":true}');
    } finally {
      server.close();
    }
  }, 30_000);

  it('reads the record only from an emulator', () => {
    expect(block('getFirestore')).toContain('if (!process.env.FIRESTORE_EMULATOR_HOST) throw');
  });
});

describe('"Check it"', () => {
  it('names no command of the repository, and says that a script it names is not in the package', () => {
    expect(check).not.toContain('npm run');
    for (const [, script = ''] of guide.matchAll(/`(?:node )?(scripts\/[\w-]+\.mjs)[^`]*`/g)) {
      expect(pkg.files).not.toContain(script);
    }
    expect(check).toMatch(/`scripts\/ttl-policy\.mjs` \(in the repository, not in the package\)/);
  });
});
