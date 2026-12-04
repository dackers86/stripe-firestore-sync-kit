import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { main, manifest, wiringOf } from '../scripts/deploy-manifest.mjs';

const dir = mkdtempSync(join(tmpdir(), 'deploy-manifest-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
writeFileSync(join(dir, 'kit.tgz'), 'packed');
writeFileSync(
  join(dir, 'package.json'),
  JSON.stringify({
    dependencies: { '@dacks_developer/stripe-firestore-sync-kit': 'file:kit.tgz' },
  }),
);
writeFileSync(
  join(dir, 'index.js'),
  'kit.createPaymentHandlers({ erased, payments: kit.createFirestorePaymentStore(db) });\nkit.createInvoiceHandlers({ invoices });\n',
);
writeFileSync(join(dir, '.secret.local'), 'STRIPE_KEY=made-up-value');
writeFileSync(join(dir, '.env'), 'OTHER=made-up-value');
const git = (args) => (args[0] === 'rev-parse' ? `${'a'.repeat(40)}\n` : '');

describe('the record of a test deployment', () => {
  it('names the commit, the packed kit, the files and the wiring, and holds no secret file or content', () => {
    const record = manifest(dir, git, new Date('2026-11-27T10:00:00Z'));
    expect(record).toMatchObject({ commit: 'a'.repeat(40), clean: true });
    expect(record.kit.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(Object.keys(record.files)).toEqual(['index.js', 'package.json']);
    expect(record.wiring['index.js']).toEqual([
      { call: 'createPaymentHandlers', namesErased: true },
      { call: 'createFirestorePaymentStore', namesErased: false },
      { call: 'createInvoiceHandlers', namesErased: false },
    ]);
    expect(JSON.stringify(record)).not.toContain('made-up-value');
  });

  it('says when the repository has local changes, and finds calls written without the kit name', () => {
    expect(manifest(dir, (args) => (args[0] === 'status' ? ' M x\n' : 'b')).clean).toBe(false);
    expect(wiringOf('createSubscriptionHandlers({ erased: false })')).toEqual([
      { call: 'createSubscriptionHandlers', namesErased: true },
    ]);
  });

  it('writes a new file once and refuses to overwrite it, and answers the usage', () => {
    const out = join(dir, 'manifest.json');
    expect(main([dir, out])).toBe(0);
    expect(JSON.parse(readFileSync(out, 'utf8')).files['index.js']).toBeDefined();
    expect(main([dir, out])).toBe(1);
    expect(main([])).toBe(2);
  });
});
