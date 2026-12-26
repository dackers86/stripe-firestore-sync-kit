import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseAllowlist, scanFiles, scanText } from '../scripts/scan-secrets.mjs';

// Key-shaped values are built at run time so that this file never contains one.
const live = 'sk_' + 'live_' + 'A1b2C3d4E5f6G7h8I9j0K1l2';
const restricted = 'rk_' + 'live_' + 'Zz9Yy8Xx7Ww6Vv5Uu4Tt3Ss2';
const testKey = 'sk_' + 'test_' + 'Qq1Ww2Ee3Rr4Tt5Yy6Uu7Ii8';
const hook = 'whsec_' + 'Abcdef0123456789Abcdef0123';
const block = '-----BEGIN ' + 'RSA PRIVATE KEY-----';
const aws = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const npmToken = 'npm_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
const google = 'AIza' + 'Sy' + 'A'.repeat(33);

describe('scan-secrets', () => {
  it('finds each high-signal pattern and reports the pattern id and line only', () => {
    const text = ['clean', live, restricted, testKey, hook, block, aws, google].join('\n');
    const hits = scanText(text);
    expect(hits.map((h) => h.id)).toEqual([
      'stripe-key',
      'stripe-key',
      'stripe-key',
      'stripe-webhook-secret',
      'private-key-block',
      'aws-access-key',
      'google-api-key',
    ]);
    expect(hits.map((h) => h.line)).toEqual([2, 3, 4, 5, 6, 7, 8]);
    expect(JSON.stringify(hits)).not.toContain('A1b2C3');
  });

  it('finds each kind of GitHub token, built at run time, and reports only the id and line', () => {
    const body = 'Ab1Cd2Ef3Gh4Ij5Kl6Mn7Op8Qr9St0Uv1Wx2';
    const tokens = ['ghp_', 'gho_', 'ghu_', 'ghs_', 'ghr_'].map((prefix) => prefix + body);
    const fine = 'github_' + 'pat_' + '11ABCDEFG0' + 'abcdefghijkl' + '_' + 'Z'.repeat(40);
    const hits = scanText(['clean', ...tokens, fine].join('\n'));
    expect(hits.map((h) => h.id)).toEqual(new Array(6).fill('github-token'));
    expect(hits.map((h) => h.line)).toEqual([2, 3, 4, 5, 6, 7]);
    expect(JSON.stringify(hits)).not.toContain(body);
  });

  it('passes GitHub token prefixes that are too short to be a token', () => {
    expect(scanText('ghp_ and gho_x and github_pat_ and ghs_short are only prefixes')).toEqual([]);
  });

  it('passes ordinary text and short look-alikes', () => {
    expect(scanText('sk_live_ and whsec_ and AKIA are only prefixes; so is sk_test_x')).toEqual([]);
  });

  it('allows an obviously fake value only by an exact allowlist entry', () => {
    const allow = parseAllowlist(`# comment\n\n${live}\n`);
    expect(scanText(live, allow)).toEqual([]);
    expect(scanText(restricted, allow)).toHaveLength(1);
    expect(scanText(live + 'EXTRA', allow)).toHaveLength(1);
  });

  it('scans files, skips binary files and never prints the match', () => {
    const dir = mkdtempSync(join(tmpdir(), 'secrets-'));
    writeFileSync(join(dir, 'a.txt'), `x\n${live}\n`);
    writeFileSync(join(dir, 'b.bin'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(live)]));
    writeFileSync(join(dir, 'c.txt'), 'nothing here\n');
    const hits = scanFiles(dir, ['a.txt', 'b.bin', 'c.txt', 'missing.txt']);
    expect(hits).toEqual([{ file: 'a.txt', line: 2, id: 'stripe-key' }]);
  });

  it('finds an npm token, and only the id and line', () => {
    const hits = scanText(['clean', `token=${npmToken}`, 'npm_short'].join('\n'));
    expect(hits).toEqual([{ line: 2, id: 'npm-token' }]);
    expect(JSON.stringify(hits)).not.toContain('a1B2c3');
  });

  it('reports a file over the size limit instead of skipping it silently', () => {
    const dir = mkdtempSync(join(tmpdir(), 'secrets-'));
    writeFileSync(join(dir, 'big.txt'), `${live}\n${'x'.repeat(1_000_001)}`);
    writeFileSync(join(dir, 'ok.txt'), 'nothing here\n');
    expect(scanFiles(dir, ['big.txt', 'ok.txt'])).toEqual([
      { file: 'big.txt', line: 0, id: 'file-too-large-to-scan' },
    ]);
  });
});
