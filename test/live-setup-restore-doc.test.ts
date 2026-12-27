import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createBackfill, EVENTS_RETENTION_DAYS, type EventsListParams } from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(root, 'docs/live-setup.md'), 'utf8');
const section = page.slice(page.indexOf('## Expiry and backups'), page.indexOf('## Rate limiting'));
const text = section.replace(/\s+/g, ' ');

describe('the page on what to do after a Firestore restore', () => {
  it('repeats the erasures before the backfill', () => {
    expect(text).toContain('Repeat the erasures first');
    expect(text.indexOf('Repeat the erasures first')).toBeLessThan(
      text.indexOf('run the backfill'),
    );
  });

  it('runs the backfill with undeliveredOnly false and since the backup time', () => {
    expect(text).toContain('`undeliveredOnly: false`');
    expect(text).toContain('`since` set to the time of the backup');
  });

  it('says how far back Stripe lists events and that an older gap needs another route', () => {
    expect(text).toContain('last 30 days');
    expect(EVENTS_RETENTION_DAYS).toBe(30);
    expect(text).toMatch(/older than 30 days/);
  });

  it('is right that the default skips delivered events and `undeliveredOnly: false` lists them', async () => {
    const asked: EventsListParams[] = [];
    const run = async (undeliveredOnly: boolean | undefined) => {
      asked.length = 0;
      await createBackfill({
        events: {
          list: (params) => {
            asked.push(params);
            return Promise.resolve({ data: [], has_more: false });
          },
        },
        process: () => Promise.reject(new Error('no event')),
        types: ['customer.subscription.updated'],
        since: Math.floor(Date.now() / 1000) - 3600,
        ...(undeliveredOnly === undefined ? {} : { undeliveredOnly }),
      })();
      return asked[0];
    };
    expect((await run(undefined))?.delivery_success).toBe(false);
    expect((await run(false))?.delivery_success).toBeUndefined();
  });
});
