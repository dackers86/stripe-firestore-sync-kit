import { describe, expect, it } from 'vitest';
import { clean, keyOf, marker, safeTitle } from '../scripts/upstream-text.mjs';

describe('untrusted text', () => {
  it('removes markup, links, mentions, issue references and backticks, and caps the length', () => {
    const out = clean(
      'Hi @example-owner see #12, [x](https://evil.example/a) <b>bold</b> https://evil.example/b `code` ```fence```',
      200,
    );
    for (const bad of ['@example-owner', '#12', 'evil.example', '<b>', '`', ']('])
      expect(out).not.toContain(bad);
    expect(clean('word '.repeat(500), 100).length).toBeLessThanOrEqual(101);
    expect(clean('a\u0000b‮c', 50)).toBe('a b c');
  });
  it('limits a title to plain characters and never puts a mention or reference in it', () => {
    const t = safeTitle(
      'Release @someone #1 [x](https://evil.example) <script> ' + 'z'.repeat(200),
    );
    expect(t.length).toBeLessThanOrEqual(80);
    expect(t).not.toMatch(/[@#<>[\]()`]/);
    expect(t).not.toContain('evil.example');
  });
  it('keys a change by source and entry, as 12 hex of a hash', () => {
    expect(keyOf('a', 'b')).toMatch(/^[0-9a-f]{12}$/);
    expect(keyOf('a', 'b')).toBe(keyOf('a', 'b'));
    expect(keyOf('a', 'b')).not.toBe(keyOf('a', 'c'));
    expect(keyOf('a', 'b')).not.toBe(keyOf('b', 'a'));
    expect(marker('0123456789ab')).toBe('<!-- upstream:0123456789ab -->');
  });
});
