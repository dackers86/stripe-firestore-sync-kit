import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAKE_SECRET, header } from './sign.js';

const DIR = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'fixtures', 'stripe-events');

/** A golden event: the exact text of a fixture file, parsed. Fixtures are hand-written from the public API reference, in test mode, with made-up ids. */
export interface GoldenEvent {
  readonly file: string;
  readonly type: string;
  readonly id: string;
  readonly body: string;
  readonly json: Record<string, unknown>;
}

export const goldenFiles = (): string[] =>
  readdirSync(DIR)
    .filter((f) => f.endsWith('.json'))
    .sort();

export function golden(type: string): GoldenEvent {
  const file = `${type}.json`;
  const body = readFileSync(join(DIR, file), 'utf8');
  const json = JSON.parse(body) as Record<string, unknown>;
  return { file, type, id: String(json['id']), body, json };
}

/** The same event under another event id (a distinct delivery of the same kind), re-serialised. */
export function withId(event: GoldenEvent, id: string): GoldenEvent {
  const json = { ...event.json, id };
  return { ...event, id, json, body: JSON.stringify(json) };
}

/** A signed webhook request for a golden event at the given signing time (seconds). */
export function signedRequest(event: GoldenEvent, atSeconds: number, secret: string = FAKE_SECRET) {
  return {
    method: 'POST',
    headers: { 'stripe-signature': header(secret, atSeconds, event.body) },
    rawBody: event.body,
  };
}
