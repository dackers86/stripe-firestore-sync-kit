import { describe, expect, it } from 'vitest';
import { TOLERANCE, compare } from '../scripts/evals-gate-compare.mjs';
import { TASKS, baselineFile, records, smoke } from './support/evals-gate-fixtures.mjs';

describe('a run that matches the baseline', () => {
  it('passes, and the only public text is the word passed', () => {
    const r = compare(records(), baselineFile());
    expect(r).toMatchObject({ verdict: 'pass', outcome: 'pass', retry: false });
    expect(r.public).toBe('passed');
  });

  it('passes at the edge of what is allowed: 3 of 36 fewer standards cases, and 1 fewer fix and 1 fewer clean commit in the smoke tasks', () => {
    expect(TOLERANCE).toEqual({ standardsOutOf: 3, smoke: 1 });
    const edge = records({
      std: 27,
      tasks: { [TASKS[0]]: { hidden: 2, standards: 2 } },
    });
    expect(compare(edge, baselineFile()).verdict).toBe('pass');
  });
});

describe('what counts as a regression', () => {
  const first = (rs) => compare(rs, baselineFile());

  it('is 4 or more standards cases fewer than the baseline', () => {
    const r = first(records({ std: 26 }));
    expect(r).toMatchObject({ verdict: 'error', outcome: 'confirm', retry: true });
    expect(r.owner.failures).toEqual([
      { metric: 'standards guided', baseline: '30 of 36', current: '26 of 36' },
    ]);
  });

  it('is 2 or more fixes fewer, or 2 or more clean commits fewer, in the smoke tasks, counted over all tasks', () => {
    const fixes = first(records({ tasks: { [TASKS[0]]: { hidden: 1 } } }));
    expect(fixes.owner.failures).toEqual([
      { metric: 'smoke fixed guided', baseline: '9 of 9', current: '7 of 9' },
    ]);
    const clean = first(
      records({ tasks: { [TASKS[0]]: { standards: 2 }, [TASKS[1]]: { standards: 2 } } }),
    );
    expect(clean.owner.failures).toEqual([
      { metric: 'smoke clean commit guided', baseline: '9 of 9', current: '7 of 9' },
    ]);
  });

  it('names a task that was fixed in every baseline run and is now fixed in none, even when the totals are within the allowance', () => {
    const lost = first(records({ tasks: { [TASKS[1]]: { hidden: 0 } } }));
    expect(lost.owner.failures).toContainEqual({
      metric: 'task fixed in every baseline run, now in none',
      task: TASKS[1],
      baseline: '3 of 3',
      current: '0 of 3',
    });
    const better = compare(
      records({ tasks: { [TASKS[1]]: { hidden: 0 } } }),
      baselineFile({ smoke: smoke({ [TASKS[1]]: { hidden: 2 } }) }),
    );
    expect(better.owner.failures.map((f) => f.metric)).not.toContain(
      'task fixed in every baseline run, now in none',
    );
  });

  it('is not a regression when the numbers are better than the baseline', () => {
    expect(compare(records({ std: 36 }), baselineFile()).outcome).toBe('pass');
  });
});

describe('the confirming run', () => {
  const bad = () => records({ std: 20 });
  it('asks for one more run on the first regression, and ends as not evaluated until it is made', () => {
    const r = compare(bad(), baselineFile());
    expect(r).toMatchObject({ verdict: 'error', outcome: 'confirm', retry: true });
    expect(r.public).toBe('not evaluated');
  });

  it('fails only when both runs regress', () => {
    const r = compare(bad(), baselineFile(), { first: bad() });
    expect(r).toMatchObject({ verdict: 'fail', outcome: 'regression', retry: false });
    expect(r.public).toBe('failed: guidance regression, owner has details');
  });

  it('is unstable, for the owner to review, when the second run is clean: not a pass and not a failure', () => {
    const r = compare(records(), baselineFile(), { first: bad() });
    expect(r).toMatchObject({ verdict: 'error', outcome: 'unstable', retry: false });
    expect(r.public).toBe('not evaluated');
    expect(r.owner.text).toContain('unstable, owner review');
  });

  it('ignores a first run that did not regress, and refuses one made with another model', () => {
    expect(compare(records(), baselineFile(), { first: records() }).outcome).toBe('pass');
    const other = records({ std: 20, over: { modelDigest: 'b'.repeat(12) } });
    expect(compare(bad(), baselineFile(), { first: other }).outcome).toBe('rebaseline');
  });
});

describe('what cannot be compared', () => {
  it('needs a new baseline when the model digest, the model, the temperature or the repeats changed', () => {
    for (const over of [
      { modelDigest: 'b'.repeat(12) },
      { modelDigest: 'unknown' },
      { model: 'other:1b' },
      { temperature: 0 },
      { repeats: 5 },
    ]) {
      const r = compare(records({ over }), baselineFile());
      expect(r, JSON.stringify(over)).toMatchObject({
        verdict: 'error',
        outcome: 'rebaseline',
        retry: false,
      });
      expect(r.owner.text).toContain('rebaseline needed');
    }
  });

  it('is not evaluated when there is no baseline yet, and never passes', () => {
    const r = compare(records(), { schemaVersion: 1, baseline: null });
    expect(r).toMatchObject({ verdict: 'error', outcome: 'baseline_missing' });
    expect(r.public).toBe('not evaluated');
  });
});
