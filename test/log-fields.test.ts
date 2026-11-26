import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');

// The fields that a log line of these modules may carry. The operations page lists the Stripe identifiers among them.
const ALLOWED = new Set([
  'code',
  'eventId',
  'type',
  'reason',
  'errorClass',
  'errorCode',
  'apiVersion',
  'subscriptionId',
  'unlinkedCount',
]);
const FILES = [
  'src/webhook/handler.ts',
  'src/webhook/worker.ts',
  'src/webhook/queued.ts',
  'src/subscriptions/sync.ts',
];

/** The object keys written inside each `log({ ... })` call of a module. */
function logKeys(source: string): string[] {
  return [...source.matchAll(/log\(\{([\s\S]*?)\}\)/g)].flatMap((m) =>
    [...(m[1] ?? '').matchAll(/([A-Za-z_]+)\s*:/g)].map((k) => k[1] ?? ''),
  );
}

describe('the fields of the log lines', () => {
  for (const file of FILES) {
    it(`${file} logs only the fields that the operations page lists`, () => {
      const keys = logKeys(read(file));
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.filter((k) => !ALLOWED.has(k))).toEqual([]);
    });
  }

  it('the operations page lists the identifiers the log lines carry', () => {
    const ops = read('docs/operations.md');
    expect(ops).toContain('## Logs');
    expect(ops).toContain('the event id and the event type');
    expect(ops).toContain('the subscription id');
    expect(ops).toMatch(
      /No key, secret, signature, request body, email, name or card data is logged/,
    );
  });

  it('the handler comment no longer says that it logs fixed codes only', () => {
    expect(read('src/webhook/handler.ts')).not.toContain('Logs fixed codes only.');
  });
});
