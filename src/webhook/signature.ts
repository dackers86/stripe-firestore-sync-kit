import { createHmac, timingSafeEqual } from 'node:crypto';

/** What was read from a `Stripe-Signature` header: the signing time and every `v1` signature. */
export interface ParsedSignatureHeader {
  readonly timestamp: number;
  readonly signatures: readonly string[];
}

export type VerifyFailure = 'missing_header' | 'malformed_header' | 'no_match' | 'stale';

export type VerifyResult =
  { readonly ok: true } | { readonly ok: false; readonly reason: VerifyFailure };

export interface VerifyInput {
  /** The exact bytes (or the exact UTF-8 text) of the request body. Never a parsed and re-serialised copy. */
  readonly rawBody: string | Uint8Array;
  readonly header: string | undefined;
  /** The endpoint signing secret, used whole (including its `whsec_` prefix) as the HMAC key. */
  readonly secret: string;
  readonly nowSeconds: number;
  /** Largest allowed distance between the signing time and now, in seconds. Must be above zero. */
  readonly toleranceSeconds: number;
}

const TIMESTAMP = /^\d{1,15}$/;
const SHA256_HEX = /^[0-9a-fA-F]{64}$/;

/**
 * Reads the header as a list of `name=value` entries separated by commas. Keeps the `t` value and every `v1` value;
 * ignores every other entry (the `v0` test scheme, the unsigned debug entries and anything added later), so the result
 * does not depend on entry order or count. Returns null when there is no usable timestamp or no `v1` entry.
 */
export function parseSignatureHeader(header: string): ParsedSignatureHeader | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const entry of header.split(',')) {
    const at = entry.indexOf('=');
    if (at < 0) continue;
    const name = entry.slice(0, at);
    const value = entry.slice(at + 1);
    if (name === 't') {
      if (timestamp !== null || !TIMESTAMP.test(value)) return null;
      timestamp = Number(value);
    } else if (name === 'v1') {
      signatures.push(value);
    }
  }
  if (timestamp === null || !Number.isSafeInteger(timestamp) || signatures.length === 0)
    return null;
  return { timestamp, signatures };
}

/** The HMAC-SHA-256 of `<timestamp>.<raw body>` keyed with the secret, as raw bytes. */
function expectedSignature(
  secret: string,
  timestamp: number,
  rawBody: string | Uint8Array,
): Buffer {
  const hmac = createHmac('sha256', secret);
  hmac.update(`${String(timestamp)}.`, 'utf8');
  hmac.update(typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : rawBody);
  return hmac.digest();
}

/**
 * Verifies a webhook request the way Stripe's public documentation describes: the signature is checked FIRST against every
 * `v1` entry in constant time; only a request with a matching signature is then checked for age. A forged request therefore
 * learns nothing about the clock, and a replay outside the tolerance is refused even though its signature is genuine.
 */
export function verifySignature(input: VerifyInput): VerifyResult {
  if (!Number.isFinite(input.toleranceSeconds) || input.toleranceSeconds <= 0) {
    throw new RangeError(
      'tolerance must be a number above zero (zero would disable the recency check)',
    );
  }
  if (input.header === undefined || input.header === '')
    return { ok: false, reason: 'missing_header' };
  const parsed = parseSignatureHeader(input.header);
  if (parsed === null) return { ok: false, reason: 'malformed_header' };

  const expected = expectedSignature(input.secret, parsed.timestamp, input.rawBody);
  let matched = false;
  for (const candidate of parsed.signatures) {
    if (!SHA256_HEX.test(candidate)) continue;
    const bytes = Buffer.from(candidate, 'hex');
    if (timingSafeEqual(bytes, expected)) matched = true; // keep going: every entry is compared, no early exit on a match
  }
  if (!matched) return { ok: false, reason: 'no_match' };
  if (Math.abs(input.nowSeconds - parsed.timestamp) > input.toleranceSeconds)
    return { ok: false, reason: 'stale' };
  return { ok: true };
}
