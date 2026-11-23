import { describe, expect, it } from 'vitest';
import { buildDigest } from '../scripts/weekly-digest.mjs';
import { base, fakeGh, noFiles, text } from './support/digest-fixtures.mjs';

describe('the digest', () => {
  it('has the scorecard in offline mode, the watcher, the survivor counts, the retro issues and the review log', async () => {
    const { gh } = fakeGh();
    const out = text(await buildDigest({ ...base, gh }));
    expect(out).toContain('Weekly digest, 2026-11-30');
    expect(out).toContain('| Dimension | Result | Target | Score |');
    expect(out).toContain('skipped (--offline)'); // the audit and GitHub readings of the scorecard
    expect(out).toContain('run 4242, conclusion success, 2026-11-27');
    expect(out).toContain('Open issues labelled upstream-change: 3');
    expect(out).toContain('killed 2, survived 1, not covered 1');
    expect(out).toContain('report of 2026-11-27');
    expect(out).toContain('Open (2):');
    expect(out).toContain('#219 okf: the root index points to every folder');
    expect(out).toContain('Closed: 1');
  });

  it('keeps every unknown unknown, with its reason, and never turns one into a zero', async () => {
    const out = text(
      await buildDigest({
        ...base,
        readText: noFiles,
        run: async () => {
          throw new Error('could not start');
        },
      }),
    );
    expect(out).toContain('Could not be read, so not scored and not ranked:');
    expect(out).toMatch(/Tests: .+/);
    expect(out).not.toMatch(/\| Tests \| 0 /);
    expect(out).toContain('unknown');
  });

  it('says "no report yet" when the saved report is missing, and "unreadable" for one that is not a report, never a zero count', async () => {
    const missing = text(await buildDigest({ ...base, readText: noFiles }));
    expect(missing).toContain('no report yet');
    expect(missing).not.toContain('survived 0');
    const broken = text(
      await buildDigest({
        ...base,
        readText: (p) => (p.includes('mutation') ? '{not json' : noFiles()),
      }),
    );
    expect(broken).toContain('report unreadable');
    expect(broken).not.toContain('survived 0');
    const empty = text(
      await buildDigest({
        ...base,
        readText: (p) => (p.includes('mutation') ? '{"files":{}}' : noFiles()),
      }),
    );
    expect(empty).toContain('report unreadable');
  });
});
