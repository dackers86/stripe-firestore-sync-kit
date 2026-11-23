import { describe, expect, it } from 'vitest';
import { parseSignatureHeader, verifySignature } from '../src/webhook/signature.js';
import { FAKE_SECRET, eventBody, header, sign } from './support/sign.js';

const NOW = 1_798_765_432;
const BODY = eventBody();

function verify(overrides: Partial<Parameters<typeof verifySignature>[0]> = {}) {
  return verifySignature({
    rawBody: BODY,
    header: header(FAKE_SECRET, NOW, BODY),
    secret: FAKE_SECRET,
    nowSeconds: NOW,
    toleranceSeconds: 300,
    ...overrides,
  });
}

describe('parseSignatureHeader', () => {
  it('keeps the timestamp and every v1 value and ignores every other entry', () => {
    const parsed = parseSignatureHeader(
      't=123,v1=aa,v1=bb,v0=cc,secret=whsec_xxx,destination=we_1,payload=a25aefc6,future=9',
    );
    expect(parsed).toEqual({ timestamp: 123, signatures: ['aa', 'bb'] });
  });

  it('does not depend on entry order or count', () => {
    expect(parseSignatureHeader('v1=aa,t=5')).toEqual({ timestamp: 5, signatures: ['aa'] });
  });

  it('rejects a header without a timestamp or without a v1 entry', () => {
    expect(parseSignatureHeader('v1=aa')).toBeNull();
    expect(parseSignatureHeader('t=5')).toBeNull();
    expect(parseSignatureHeader('t=5,v0=aa')).toBeNull();
    expect(parseSignatureHeader('')).toBeNull();
  });

  it('rejects a timestamp that is not a plain non-negative integer, or that appears twice', () => {
    for (const bad of [
      't=abc,v1=aa',
      't=-5,v1=aa',
      't=1.5,v1=aa',
      't= 5,v1=aa',
      't=,v1=aa',
      't=5,t=6,v1=aa',
      't=99999999999999999999,v1=aa',
    ]) {
      expect(parseSignatureHeader(bad), bad).toBeNull();
    }
  });

  it('rejects a timestamp with anything after its digits', () => {
    expect(parseSignatureHeader('t=123abc,v1=aa')).toBeNull();
    expect(parseSignatureHeader('t=123 ,v1=aa')).toBeNull();
  });

  it('skips entries without an equals sign instead of failing', () => {
    expect(parseSignatureHeader('junk,t=5,v1=aa')).toEqual({ timestamp: 5, signatures: ['aa'] });
  });
});

describe('verifySignature', () => {
  it('accepts a valid signature inside the tolerance', () => {
    expect(verify()).toEqual({ ok: true });
  });

  it('uses the whole secret string, including its whsec_ prefix, as the key', () => {
    const wrongKey = FAKE_SECRET.slice('whsec_'.length);
    expect(verify({ header: header(wrongKey, NOW, BODY) })).toEqual({
      ok: false,
      reason: 'no_match',
    });
  });

  it('rejects a wrong secret, a tampered body and a tampered timestamp', () => {
    expect(verify({ secret: `${FAKE_SECRET}x` })).toEqual({ ok: false, reason: 'no_match' });
    expect(verify({ rawBody: `${BODY} ` })).toEqual({ ok: false, reason: 'no_match' });
    const tampered = `t=${String(NOW + 1)},v1=${sign(FAKE_SECRET, NOW, BODY)}`;
    expect(verify({ header: tampered, nowSeconds: NOW + 1 })).toEqual({
      ok: false,
      reason: 'no_match',
    });
  });

  it('rejects a body that was parsed and re-serialised (the raw bytes are what is signed)', () => {
    const pretty = JSON.stringify(JSON.parse(BODY), null, 2);
    expect(verify({ rawBody: pretty })).toEqual({ ok: false, reason: 'no_match' });
  });

  it('accepts when at least one v1 entry matches (a rolled secret sends two) and ignores v0 and unknown entries', () => {
    const good = sign(FAKE_SECRET, NOW, BODY);
    const h = `t=${String(NOW)},v1=${'0'.repeat(64)},v1=${good},v0=${good},debug=whatever`;
    expect(verify({ header: h })).toEqual({ ok: true });
    expect(verify({ header: `t=${String(NOW)},v0=${good}` })).toEqual({
      ok: false,
      reason: 'malformed_header',
    });
  });

  it('never accepts the unsigned debug entries as authentication', () => {
    const forged = `t=${String(NOW)},v1=${'0'.repeat(64)},payload=${'a'.repeat(8)},secret=${FAKE_SECRET},destination=we_1`;
    expect(verify({ header: forged })).toEqual({ ok: false, reason: 'no_match' });
  });

  it('reports a missing or malformed header', () => {
    expect(verify({ header: undefined })).toEqual({ ok: false, reason: 'missing_header' });
    expect(verify({ header: '' })).toEqual({ ok: false, reason: 'missing_header' });
    expect(verify({ header: 'nonsense' })).toEqual({ ok: false, reason: 'malformed_header' });
  });

  it('rejects a valid signature whose timestamp is too old or too far in the future', () => {
    const old = NOW - 301;
    expect(verify({ header: header(FAKE_SECRET, old, BODY) })).toEqual({
      ok: false,
      reason: 'stale',
    });
    const future = NOW + 301;
    expect(verify({ header: header(FAKE_SECRET, future, BODY) })).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('accepts a timestamp exactly at the tolerance edge but not one second beyond', () => {
    expect(verify({ header: header(FAKE_SECRET, NOW - 300, BODY) })).toEqual({ ok: true });
    expect(verify({ header: header(FAKE_SECRET, NOW + 300, BODY) })).toEqual({ ok: true });
    expect(verify({ header: header(FAKE_SECRET, NOW - 301, BODY) })).toEqual({
      ok: false,
      reason: 'stale',
    });
  });

  it('checks the signature BEFORE the timestamp, so a forged old request reports no_match, not stale', () => {
    const forgedOld = `t=${String(NOW - 10_000)},v1=${'0'.repeat(64)}`;
    expect(verify({ header: forgedOld })).toEqual({ ok: false, reason: 'no_match' });
  });

  it('refuses a zero or negative tolerance (zero would disable the recency check)', () => {
    expect(() => verify({ toleranceSeconds: 0 })).toThrow('tolerance');
    expect(() => verify({ toleranceSeconds: -1 })).toThrow('tolerance');
    expect(() => verify({ toleranceSeconds: Number.NaN })).toThrow('tolerance');
  });

  it('treats signatures that are not hex, or are the wrong length, as non-matching without throwing', () => {
    for (const sig of [
      'zz',
      'ab',
      'g'.repeat(64),
      '0'.repeat(63),
      '0'.repeat(65),
      'AB'.repeat(32),
    ]) {
      expect(verify({ header: `t=${String(NOW)},v1=${sig}` }), sig).toEqual({
        ok: false,
        reason: 'no_match',
      });
    }
  });

  it('refuses a signature with junk before or after the 64 hex characters, without throwing', () => {
    const good = sign(FAKE_SECRET, NOW, BODY);
    for (const candidate of [`zz${good}`, `${good}zz`, `${good}00`, ` ${good}`]) {
      expect(verify({ header: `t=${String(NOW)},v1=${candidate}` }), candidate.slice(0, 4)).toEqual(
        { ok: false, reason: 'no_match' },
      );
    }
  });

  it('accepts an upper-case hex signature of the right value', () => {
    const upper = sign(FAKE_SECRET, NOW, BODY).toUpperCase();
    expect(verify({ header: `t=${String(NOW)},v1=${upper}` })).toEqual({ ok: true });
  });

  it('verifies a byte body exactly like the same text body', () => {
    const bytes = new TextEncoder().encode(BODY);
    expect(verify({ rawBody: bytes })).toEqual({ ok: true });
    const withEmoji = eventBody({ note: 'café \u{1F600}' });
    expect(
      verify({
        rawBody: new TextEncoder().encode(withEmoji),
        header: header(FAKE_SECRET, NOW, withEmoji),
      }),
    ).toEqual({ ok: true });
  });

  it('compares with a constant-time function', async () => {
    const { readFileSync } = await import('node:fs');
    const source = readFileSync(new URL('../src/webhook/signature.ts', import.meta.url), 'utf8');
    expect(source).toContain('timingSafeEqual');
    expect(source).not.toMatch(/signature\s*===|===\s*signature/);
  });
});
