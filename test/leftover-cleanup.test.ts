import { describe, expect, it } from 'vitest';
import { cleanLeftovers } from './integration/leftover-cleanup.js';

const EMPTY = {
  sessions: [],
  intents: [],
  endpoints: [],
  clocks: [],
  customers: [],
  prices: [],
  products: [],
};
const run = (id: string, more: object = {}) => ({
  id,
  since: 5,
  cleaned: false,
  running: [] as number[],
  ...more,
});

describe('the clean-up of interrupted runs', () => {
  it('goes only through runs that ended with objects still to clean, each by its own id and time', async () => {
    const asked: unknown[] = [];
    const marked: string[] = [];
    const lines: string[] = [];
    const ok = await cleanLeftovers(
      [run('aaaaaa'), run('bbbbbb', { running: [7] }), run('cccccc', { cleaned: true })],
      {
        remove: (id, since) => {
          asked.push([id, since]);
          return Promise.resolve({ acted: 2, left: EMPTY, untagged: ['cus_1'] });
        },
        mark: (id) => marked.push(id),
        say: (line) => lines.push(line),
      },
    );
    expect(ok).toBe(true);
    expect(asked).toEqual([['aaaaaa', 5]]);
    expect(marked).toEqual(['aaaaaa']);
    expect(lines).toEqual([
      'run aaaaaa: left as they are, without the run tag: cus_1',
      'run aaaaaa: 2 object(s) removed, ended or archived',
    ]);
  });

  it('keeps the record of a run that still has objects or could not be listed, prints no error message, and goes on', async () => {
    const marked: string[] = [];
    const lines: string[] = [];
    const ok = await cleanLeftovers([run('aaaaaa'), run('bbbbbb'), run('cccccc')], {
      remove: (id) => {
        if (id === 'aaaaaa') return Promise.reject(new TypeError('a message with a value'));
        const left = id === 'bbbbbb' ? { ...EMPTY, customers: ['cus_2'] } : EMPTY;
        return Promise.resolve({ acted: 0, left, untagged: [] });
      },
      mark: (id) => marked.push(id),
      say: (line) => lines.push(line),
    });
    expect(ok).toBe(false);
    expect(marked).toEqual(['cccccc']);
    expect(lines).toContain('run aaaaaa: the clean-up failed (TypeError); its record is kept');
    expect(lines).toContain('run bbbbbb: still in the account: customers cus_2');
    expect(lines.join(' ')).not.toContain('a message');
  });
});
