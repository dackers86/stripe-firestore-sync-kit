import { describe, expect, it } from 'vitest';
import { buildDigest, main } from '../scripts/weekly-digest.mjs';
import { base, fakeGh, labelled, text } from './support/digest-fixtures.mjs';

describe('the digest from GitHub', () => {
  it('shows an unreadable GitHub answer as unknown, not as zero issues', async () => {
    const failing = async () => {
      throw new Error('network down');
    };
    const out = text(await buildDigest({ ...base, gh: failing }));
    expect(out).toContain('not read: GitHub could not be read');
    expect(out).not.toContain('labelled upstream-change: 0');
    const garbage = text(await buildDigest({ ...base, gh: async () => 'not json' }));
    expect(garbage).toContain('not read: GitHub gave an answer that could not be used');
  });

  it('prints counts and ids only: no issue title or body of the watcher, and no run title', async () => {
    const { gh } = fakeGh();
    const out = text(await buildDigest({ ...base, gh }));
    expect(out).not.toContain('SECRET');
    expect(out).not.toContain('private words');
    expect(out).not.toContain('headBranch');
  });

  it('asks GitHub for the fields it needs only, and makes read calls only', async () => {
    const { gh, calls } = fakeGh();
    await buildDigest({ ...base, gh });
    for (const args of calls) {
      expect(['run', 'issue']).toContain(args[0]);
      expect(['list']).toContain(args[1]);
    }
    const watcher = calls.find((a) => a.join(' ').includes('--label upstream-change')).join(' ');
    expect(watcher).toContain('--json number');
    expect(watcher).not.toContain('title');
    expect(calls.map((a) => a.join(' ')).join('\n')).toContain('--workflow upstream-watch');
  });

  it('counts the closed retro issues, lists only the open ones, and cuts a long or odd title', async () => {
    const { gh } = fakeGh({
      retro: [
        { number: 1, title: `x${'y'.repeat(300)}\u0000\n`, state: 'OPEN' },
        { number: 2, title: 'done', state: 'CLOSED' },
        { number: 3, title: 'also done', state: 'CLOSED' },
      ],
    });
    const out = text(await buildDigest({ ...base, gh }));
    expect(out).toContain('Closed: 2');
    expect(out).not.toContain('also done');
    const line = out.split('\n').find((l) => l.startsWith('  #1 '));
    expect(line.length).toBeLessThanOrEqual(130);
    expect([...line].every((ch) => ch.codePointAt(0) >= 32)).toBe(true);
  });

  it('says 200 or more when GitHub returns the whole page', async () => {
    const { gh } = fakeGh({ labelled: labelled(200) });
    expect(text(await buildDigest({ ...base, gh }))).toContain(
      'labelled upstream-change: 200 or more',
    );
  });
  it('makes no network call without the injected function and says what was not read', async () => {
    const out = text(await buildDigest({ ...base }));
    expect(out).toContain('not read: GitHub was not asked (use --github)');
    expect(out).not.toContain('Open (');
    expect(out).toContain('Open retro issues: not read');
  });

  it('writes nothing: a file system with write calls that throw is never touched, and a failing readText is not a write', async () => {
    const forbidden = new Proxy(
      {},
      {
        get: (_t, name) => () => {
          throw new Error(`write call ${String(name)}`);
        },
      },
    );
    const { gh } = fakeGh();
    const lines = await buildDigest({ ...base, gh, fs: forbidden });
    expect(lines.length).toBeGreaterThan(10);
    const printed = [];
    const code = await main(['--github'], {
      ...base,
      gh,
      out: (l) => printed.push(l),
      err: () => undefined,
      fs: forbidden,
    });
    expect(code).toBe(0);
    expect(printed.length).toBeGreaterThan(10);
  });
});
