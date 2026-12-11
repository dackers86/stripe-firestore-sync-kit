import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/*
 * The limits that docs/operations.md states: no store is ordered by instance clocks any more, and what an app does with a queued event whose
 * job ran out of attempts.
 */
const operations = readFileSync(new URL('../docs/operations.md', import.meta.url), 'utf8');
const section = operations.slice(
  operations.indexOf('## Order of stored state'),
  operations.indexOf('### Repair a stale subscription record'),
);

describe('the 0.0.1 limits in docs/operations.md', () => {
  it('names the stores that are ordered by revision, and no store ordered by instance clocks', () => {
    expect(section).toContain('**Customer records** follow the same rule');
    expect(section).toContain('**Entitlements** follow the same rule.');
    expect(section).not.toContain('ordered by instance clocks');
  });

  it('says that a queued job out of attempts stays queued until the replay puts it back on the queue', () => {
    expect(section).toContain('**Queued flow: a job that runs out of attempts.**');
    expect(section).toContain('The record stays `queued`');
    expect(section).toContain('send the event again');
    expect(section).toContain('Run `createQueuedEventReplay` on a schedule');
    expect(section).not.toContain('nothing sweeps it');
  });
});
