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
const ACCOUNT = 'acct_madeup0001';
const run = (id: string, more: object = {}) => ({
  id,
  since: 5,
  cleaned: false,
  running: [] as number[],
  account: ACCOUNT as string | undefined,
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
        account: ACCOUNT,
        remove: (id, since) => {
          asked.push([id, since]);
          return Promise.resolve({ acted: 2, left: EMPTY, untagged: ['cus_1'] });
        },
        mark: (id) => marked.push(id) > 0,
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
      account: ACCOUNT,
      remove: (id) => {
        if (id === 'aaaaaa') return Promise.reject(new TypeError('a message with a value'));
        const left = id === 'bbbbbb' ? { ...EMPTY, customers: ['cus_2'] } : EMPTY;
        return Promise.resolve({ acted: 0, left, untagged: [] });
      },
      mark: (id) => marked.push(id) > 0,
      say: (line) => lines.push(line),
    });
    expect(ok).toBe(false);
    expect(marked).toEqual(['cccccc']);
    expect(lines).toContain('run aaaaaa: the clean-up failed (TypeError); its record is kept');
    expect(lines).toContain('run bbbbbb: still in the account: customers cus_2');
    expect(lines.join(' ')).not.toContain('a message');
  });

  it.each([
    ['another account', ACCOUNT, 'acct_another01', 'belongs to another Stripe account'],
    ['a record with no account id', undefined, ACCOUNT, 'holds no readable account id'],
    [
      'a key whose account cannot be read',
      ACCOUNT,
      undefined,
      'account of this key could not be read',
    ],
  ])('does nothing and keeps the record for %s, and says so', async (_, recorded, current, why) => {
    const calls: unknown[] = [];
    const lines: string[] = [];
    const ok = await cleanLeftovers([run('aaaaaa', { account: recorded })], {
      account: current,
      remove: (id) => {
        calls.push(id);
        return Promise.resolve({ acted: 0, left: EMPTY, untagged: [] });
      },
      mark: (id) => calls.push(id) > 0,
      say: (line) => lines.push(line),
    });
    expect(ok).toBe(false);
    expect(calls).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(why);
    expect(lines[0]).toContain('record is kept');
    expect(lines[0]).not.toContain('acct_');
  });
});
