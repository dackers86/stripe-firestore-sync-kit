import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * The limits of 0.0.1 that docs/operations.md states: what the stores ordered by instance clocks do, and what an app does with a queued event
 * whose job ran out of attempts.
 */
const operations = readFileSync(new URL('../docs/operations.md', import.meta.url), 'utf8');
const section = operations.slice(
  operations.indexOf('## Order of stored state'),
  operations.indexOf('### Repair a stale subscription record'),
);

describe('the 0.0.1 limits in docs/operations.md', () => {
  it('names the stores that are ordered by instance clocks and how a record is corrected', () => {
    expect(section).toContain('**Customer records: ordered by instance clocks.**');
    expect(section).toContain('**Entitlements** follow the same rule.');
    expect(section).toContain('compare it with the object in Stripe');
  });

  it('says that a queued job out of attempts stays queued until the replay puts it back on the queue', () => {
    expect(section).toContain('**Queued flow: a job that runs out of attempts.**');
    expect(section).toContain('The record stays `queued`');
    expect(section).toContain('send the event again');
    expect(section).toContain('Run `createQueuedEventReplay` on a schedule');
    expect(section).not.toContain('nothing sweeps it');
  });
});
