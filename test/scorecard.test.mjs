import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DIMENSIONS,
  formatScorecard,
  gapOf,
  rank,
  scoreAll,
  scoreDimension,
} from '../scripts/scorecard.mjs';

const spec = (id) => DIMENSIONS.find((d) => d.id === id);
const ok = (value, note) => ({ ok: true, value, ...(note ? { note } : {}) });

describe('the dimensions', () => {
  it('are the eight of the issue, each with a target and a way to measure the gap', () => {
    expect(DIMENSIONS.map((d) => d.id)).toEqual([
      'tests',
      'coverage',
      'commits',
      'hygiene',
      'licences',
      'audit',
      'issues',
      'prs',
    ]);
    for (const d of DIMENSIONS) {
      expect(['count', 'percent', 'age']).toContain(d.kind);
      expect(Number.isFinite(d.target)).toBe(true);
      if (d.kind === 'count') expect(d.cap).toBeGreaterThan(0);
    }
    expect(spec('coverage').target).toBe(90); // the threshold of vitest.config.ts
  });
});

describe('gapOf', () => {
  it('is 0 at the target and up to 1 at the worst, for a count, a percentage and an age', () => {
    expect(gapOf(spec('tests'), 0)).toBe(0);
    expect(gapOf(spec('tests'), 5)).toBe(0.5);
    expect(gapOf(spec('tests'), 10)).toBe(1);
    expect(gapOf(spec('tests'), 400)).toBe(1);
    expect(gapOf(spec('coverage'), 100)).toBe(0);
    expect(gapOf(spec('coverage'), 90)).toBe(0);
    expect(gapOf(spec('coverage'), 45)).toBe(0.5);
    expect(gapOf(spec('coverage'), 0)).toBe(1);
    expect(gapOf(spec('issues'), 0)).toBe(0);
    expect(gapOf(spec('issues'), 30)).toBe(0);
    expect(gapOf(spec('issues'), 45)).toBe(0.5);
    expect(gapOf(spec('issues'), 600)).toBe(1);
  });

  it('refuses a value that is not a number of at least 0, so a bad reading can never be scored', () => {
    for (const bad of [-1, Number.NaN, Infinity, '5', null, undefined])
      expect(() => gapOf(spec('tests'), bad), String(bad)).toThrow(RangeError);
  });
});

describe('scoreDimension', () => {
  it('scores a reading as met when the gap is 0 and as short otherwise, with a score out of 100', () => {
    expect(scoreDimension(spec('tests'), ok(0))).toMatchObject({
      status: 'met',
      value: 0,
      gap: 0,
      score: 100,
    });
    expect(scoreDimension(spec('tests'), ok(3))).toMatchObject({
      status: 'short',
      gap: 0.3,
      score: 70,
    });
    expect(scoreDimension(spec('coverage'), ok(97.03))).toMatchObject({
      status: 'met',
      score: 100,
    });
    expect(scoreDimension(spec('coverage'), ok(81))).toMatchObject({ status: 'short', score: 90 });
  });

  it('is unknown, never zero, when there is no reading, the sensor failed, or the value is not usable', () => {
    for (const reading of [
      undefined,
      null,
      {},
      { ok: false, reason: 'no such file' },
      { ok: true, value: -3 },
      { ok: true, value: Number.NaN },
      { ok: true },
    ]) {
      const d = scoreDimension(spec('tests'), reading);
      expect(d.status, JSON.stringify(reading)).toBe('unknown');
      expect(d).not.toHaveProperty('value');
      expect(d).not.toHaveProperty('score');
      expect(d).not.toHaveProperty('gap');
      expect(d.reason.length).toBeGreaterThan(3);
    }
    expect(scoreDimension(spec('tests'), { ok: false, reason: 'no such file' }).reason).toBe(
      'no such file',
    );
    expect(scoreDimension(spec('tests'), undefined).reason).toBe('no reading');
  });

  it('keeps a note that the sensor gave, and drops an empty one', () => {
    expect(scoreDimension(spec('issues'), ok(40, 'issue #12')).note).toBe('issue #12');
    expect(scoreDimension(spec('issues'), ok(40, '')).note).toBeUndefined();
  });
});

describe('rank, with a seeded set of readings', () => {
  const seeded = {
    tests: ok(0), // met
    coverage: ok(72), // gap 0.2
    commits: ok(4), // gap 0.4
    hygiene: ok(1), // gap 0.1
    licences: ok(5), // gap 1
    audit: { ok: false, reason: 'offline' }, // unknown
    issues: ok(45), // gap 0.5
    prs: ok(7), // met
  };
  const dims = scoreAll(seeded);

  it('lists the dimensions short of the target, furthest first', () => {
    expect(rank(dims).map((d) => d.id)).toEqual([
      'licences',
      'issues',
      'commits',
      'coverage',
      'hygiene',
    ]);
    expect(rank(dims).map((d) => d.gap)).toEqual([1, 0.5, 0.4, 0.2, 0.1]);
  });

  it('leaves out a dimension that meets its target and one that is unknown', () => {
    const ids = rank(dims).map((d) => d.id);
    for (const left of ['tests', 'prs', 'audit']) expect(ids).not.toContain(left);
  });

  it('keeps the order of the dimensions when two are equally far, and does not depend on the order of the input', () => {
    const tie = scoreAll({ tests: ok(5), commits: ok(5), hygiene: ok(5) });
    expect(rank(tie).map((d) => d.id)).toEqual(['tests', 'commits', 'hygiene']);
    const shuffled = [...tie].reverse();
    expect(rank(shuffled).map((d) => d.id)).toEqual(['hygiene', 'commits', 'tests']); // the order given is the tie-break: the caller's order is kept
  });

  it('is empty when everything that could be read meets its target, and when nothing could be read', () => {
    expect(rank(scoreAll({ tests: ok(0), coverage: ok(95) }))).toEqual([]);
    expect(rank(scoreAll({}))).toEqual([]);
  });
});

describe('scoreAll', () => {
  it('gives one entry per dimension, in order, with a dimension that has no reading unknown', () => {
    const dims = scoreAll({ tests: ok(0) });
    expect(dims.map((d) => d.id)).toEqual(DIMENSIONS.map((d) => d.id));
    expect(dims[0].status).toBe('met');
    expect(dims.slice(1).every((d) => d.status === 'unknown')).toBe(true);
  });
});

describe('formatScorecard', () => {
  const lines = formatScorecard(
    scoreAll({
      tests: ok(0),
      coverage: ok(81, 'branches'),
      licences: ok(5),
      issues: ok(45, 'issue 12'),
      audit: { ok: false, reason: 'offline' },
    }),
  );
  const text = lines.join('\n');

  it('shows a row for every dimension with the result, the target and a score, and unknown as unknown', () => {
    expect(lines[0]).toBe('| Dimension | Result | Target | Score |');
    expect(text).toContain('| Tests | 0 failing tests | 0 failing tests | 100 of 100 |');
    expect(text).toContain(
      '| Coverage (lowest of the four measures) | 81.00% (branches) | 90% or more | 90 of 100 |',
    );
    expect(text).toContain(
      '| Oldest open issue | 45 days (issue 12) | 30 days or fewer | 50 of 100 |',
    );
    expect(text).toContain(
      '| Dependency audit (what the package ships) | unknown | 0 vulnerabilities | unknown |',
    );
    expect(lines.filter((l) => l.startsWith('| ')).length).toBe(2 + DIMENSIONS.length);
  });

  it('uses the singular for exactly one', () => {
    const one = formatScorecard(scoreAll({ commits: ok(1), tests: ok(2), issues: ok(1) })).join(
      '\n',
    );
    expect(one).toContain(
      '| Commit standards (changes since origin/main) | 1 violation | 0 violations | 90 of 100 |',
    );
    expect(one).toContain('| Tests | 2 failing tests |');
    expect(one).toContain('| Oldest open issue | 1 day |');
  });

  it('prints the ranked list, then what could not be read with the reason', () => {
    expect(text).toContain(
      'Improvement list, furthest from the target first:\n  1. Licence check: 5 failures, target 0 failures',
    );
    expect(text).toContain('  2. Oldest open issue: 45 days (issue 12), target 30 days or fewer');
    expect(text).toContain(
      '  3. Coverage (lowest of the four measures): 81.00% (branches), target 90% or more',
    );
    expect(text).toContain('Could not be read, so not scored and not ranked:\n');
    expect(text).toContain('  - Dependency audit (what the package ships): offline');
    expect(text).toContain('  - Commit standards (changes since origin/main): no reading');
    expect(text.indexOf('Improvement list')).toBeLessThan(text.indexOf('Could not be read'));
  });

  it('says so when nothing is short, prints no unknown section when everything was read, and holds no date, no run stamp and no zero for an unknown', () => {
    const allMet = {
      tests: ok(0),
      coverage: ok(100),
      commits: ok(0),
      hygiene: ok(0),
      licences: ok(0),
      audit: ok(0),
      issues: ok(0),
      prs: ok(0),
    };
    const clean = formatScorecard(scoreAll(allMet)).join('\n');
    expect(clean).toContain('nothing: every dimension that could be read meets its target');
    expect(clean).not.toContain('Could not be read');
    expect(text).not.toMatch(/20\d\d-\d\d-\d\d|\d\d:\d\d/);
    const unknownRows = text.split('\n').filter((l) => /^\| [^|]+ \| unknown \|/.test(l));
    expect(unknownRows.length).toBeGreaterThan(0);
    for (const row of unknownRows) expect(row.endsWith('| unknown |'), row).toBe(true); // the score of an unknown is the word, not a number
  });
});

describe('the module', () => {
  it('only reads and prints: it has no call that writes a file or a folder', () => {
    const text = readFileSync(new URL('../scripts/scorecard.mjs', import.meta.url), 'utf8');
    expect(text).not.toMatch(/writeFile|appendFile|mkdir|createWriteStream|rmSync|unlink|rename\(/);
  });
});
