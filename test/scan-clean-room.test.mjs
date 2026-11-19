import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseHashes, scanFiles, scanText, sha256 } from '../scripts/scan-clean-room.mjs';

// A made-up token: the real hash list is never used as test input.
const FAKE = 'zebra-quokka-narwhal';
const hashes = new Set([sha256('quokkaword'), sha256(FAKE)]);

describe('scan-clean-room', () => {
  it('catches a planted word, case-insensitively', () => {
    expect(scanText('hello\nsome QuokkaWord here\n', hashes)).toEqual([
      { line: 2, prefix: sha256('quokkaword').slice(0, 8) },
    ]);
  });

  it('catches a planted dash-joined run however it is written', () => {
    for (const text of [
      'zebra-quokka-narwhal',
      'Zebra Quokka Narwhal',
      'zebra_quokka_narwhal',
      'ZEBRA.QUOKKA/NARWHAL',
      'zebraQuokkaNarwhal',
      'ZebraQuokkaNarwhal',
      'zebra quokka\nnarwhal',
    ]) {
      expect(scanText(text, hashes).length, text).toBeGreaterThan(0);
    }
  });

  it('passes a clean file and near misses', () => {
    expect(scanText('zebra quokka narwhals and quokkawords\nzebra, then quokka', hashes)).toEqual(
      [],
    );
  });

  it('prints only file, line and a hash prefix: never the matching text', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clean-'));
    writeFileSync(join(dir, 'a.txt'), 'x\nthe quokkaword appears\n');
    writeFileSync(join(dir, 'ok.txt'), 'fine\n');
    const hits = scanFiles(dir, ['a.txt', 'ok.txt'], hashes);
    expect(hits).toEqual([{ file: 'a.txt', line: 2, prefix: sha256('quokkaword').slice(0, 8) }]);
    const printed = JSON.stringify(hits);
    expect(printed).not.toContain('quokka');
  });

  it('scans tracked paths too and skips the hash file itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'clean-'));
    writeFileSync(join(dir, 'quokkaword.txt'), 'harmless\n');
    writeFileSync(join(dir, 'list.sha256'), 'quokkaword\n');
    const hits = scanFiles(
      dir,
      ['quokkaword.txt', 'list.sha256'],
      hashes,
      new Set(['list.sha256']),
    );
    expect(hits).toEqual([
      { file: 'quokkaword.txt', line: 0, prefix: sha256('quokkaword').slice(0, 8) },
    ]);
  });

  it('parses hash files strictly', () => {
    expect(parseHashes(`# c\n\n${sha256('a')}\n`)).toEqual(new Set([sha256('a')]));
    expect(() => parseHashes('not-a-hash\n')).toThrow();
    expect(() => parseHashes(sha256('a').toUpperCase())).toThrow();
  });

  it('loads the real hash file: 4 well-formed hashes', () => {
    const real = parseHashes(
      readFileSync(new URL('../scripts/clean-room-denylist.sha256', import.meta.url), 'utf8'),
    );
    expect(real.size).toBe(4);
    for (const h of real) expect(h).toMatch(/^[0-9a-f]{64}$/);
  });
});
