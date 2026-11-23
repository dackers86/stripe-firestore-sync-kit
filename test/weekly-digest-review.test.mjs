import { describe, expect, it } from 'vitest';
import { buildDigest, main, parseArgs, STALE_DAYS } from '../scripts/weekly-digest.mjs';
import { DAY, NOW, base, day, fakeGh, noFiles, text } from './support/digest-fixtures.mjs';

describe('the review log', () => {
  it('prints the date each of the three inputs last produced output, and flags none that is recent', async () => {
    const { gh } = fakeGh();
    const out = text(await buildDigest({ ...base, gh }));
    expect(out).toContain('scorecard: last output 2026-11-30');
    expect(out).toContain('upstream watch: last output 2026-11-27');
    expect(out).toContain('mutation survivor count: last output 2026-11-27');
    expect(out).not.toContain('review: unused');
  });

  it(`flags an input that last produced output more than ${String(STALE_DAYS)} days ago as "review: unused", and only flags`, async () => {
    const { gh } = fakeGh({
      runs: [{ databaseId: 1, conclusion: 'success', createdAt: '2026-10-20T05:43:00Z' }],
    });
    const out = text(await buildDigest({ ...base, gh, statMs: () => NOW - 40 * DAY }));
    expect(out).toContain('upstream watch: last output 2026-10-20, review: unused');
    expect(out).toContain(
      `mutation survivor count: last output ${day(NOW - 40 * DAY)}, review: unused`,
    );
    expect(out).toContain('scorecard: last output 2026-11-30');
    expect(out.match(/review: unused/g)).toHaveLength(2);
    const edge = text(await buildDigest({ ...base, gh, statMs: () => NOW - STALE_DAYS * DAY }));
    expect(edge).not.toMatch(/mutation survivor count: .*review: unused/);
  });

  it('carries a date forward from the previous digest when an input gave nothing this time, and flags it when it is old', async () => {
    const previous = [
      'scorecard: last output 2026-10-01',
      'upstream watch: last output 2026-11-20',
      'mutation survivor count: last output 2026-10-02',
    ].join('\n');
    const out = text(
      await buildDigest({
        ...base,
        previous,
        readText: noFiles,
        run: async () => {
          throw new Error('x');
        },
      }),
    );
    expect(out).toContain('scorecard: last output 2026-10-01, review: unused');
    expect(out).toContain('upstream watch: last output 2026-11-20');
    expect(out).not.toMatch(/upstream watch: .*review: unused/);
    expect(out).toContain('mutation survivor count: last output 2026-10-02, review: unused');
  });

  it('says that no output has been seen yet, without a flag, when there is no date at all', async () => {
    const out = text(await buildDigest({ ...base, readText: noFiles }));
    expect(out).toContain('mutation survivor count: no output seen yet');
    expect(out).toContain('upstream watch: no output seen yet');
    expect(out).not.toContain('review: unused');
  });
});

describe('the command line', () => {
  it('reads --github and --previous <file>, and refuses anything else', () => {
    expect(parseArgs([])).toEqual({ github: false });
    expect(parseArgs(['--github', '--previous', 'log.txt'])).toEqual({
      github: true,
      previous: 'log.txt',
    });
    for (const bad of [['--nope'], ['--previous'], ['--previous', '--github'], ['x']])
      expect(() => parseArgs(bad), JSON.stringify(bad)).toThrow(/usage/);
  });

  it('exits 2 on a bad option, prints on the given output, and uses GitHub only with --github', async () => {
    const errors = [];
    expect(await main(['--nope'], { err: (m) => errors.push(m), out: () => undefined })).toBe(2);
    expect(errors[0]).toMatch(/usage/);
    const { gh, calls } = fakeGh();
    const printed = [];
    expect(await main([], { ...base, gh, out: (l) => printed.push(l) })).toBe(0);
    expect(calls).toHaveLength(0); // no network without --github
    expect(printed.join('\n')).toContain('use --github');
    expect(await main(['--github'], { ...base, gh, out: (l) => printed.push(l) })).toBe(0);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('reads the previous digest from the given file, and treats an unreadable file as none', async () => {
    const files = { 'owner.log': 'scorecard: last output 2026-09-01' };
    const read = (p) => {
      if (p in files) return files[p];
      return noFiles();
    };
    const printed = [];
    await main(['--previous', 'owner.log'], {
      ...base,
      run: async () => {
        throw new Error('x');
      },
      readText: read,
      out: (l) => printed.push(l),
    });
    expect(printed.join('\n')).toContain('scorecard: last output 2026-09-01, review: unused');
    const none = [];
    await main(['--previous', 'missing.log'], {
      ...base,
      run: async () => {
        throw new Error('x');
      },
      readText: noFiles,
      out: (l) => none.push(l),
    });
    expect(none.join('\n')).toContain('scorecard: no output seen yet');
  });
});
