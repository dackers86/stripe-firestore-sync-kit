import { describe, expect, it } from 'vitest';
import {
  STUCK_RUNS,
  nextState,
  parseState,
  planRun,
  type BackfillState,
} from '../../src/kit/backfill-state.js';

const DAY = 86_400_000;
const at = (id: string, created = 1_000) => ({ id, created });
const result = (more: Record<string, unknown> = {}) => ({
  listed: 0,
  applied: 0,
  skipped: 0,
  duplicates: 0,
  refused: 0,
  failed: 0,
  stopped: 'complete' as const,
  ...more,
});

describe('where the scheduled backfill starts', () => {
  it('starts a full pass when nothing is stored', () => {
    expect(planRun(undefined, 5 * DAY, 'test')).toEqual({ startsPass: true });
  });

  it('resumes from the stored position inside the day', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 5 * DAY,
      passDone: true,
      stuckRuns: 0,
    };
    expect(planRun(state, 5 * DAY + DAY - 1, 'test')).toEqual({
      startsPass: false,
      resumeAfter: at('evt_a'),
    });
  });

  it('starts a new full pass a day after the last one began, once that one ended', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 5 * DAY,
      passDone: true,
      stuckRuns: 0,
    };
    expect(planRun(state, 6 * DAY, 'test')).toEqual({ startsPass: true });
  });

  it('starts a full pass when the stored state was written under the other mode', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 5 * DAY,
      passDone: true,
      stuckRuns: 0,
    };
    expect(planRun(state, 5 * DAY + 1, 'live')).toEqual({ startsPass: true });
    expect(planRun({ ...state, mode: 'live' }, 5 * DAY + 1, 'test')).toEqual({ startsPass: true });
  });

  it('keeps resuming while the pass is not finished, however old it is', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: DAY,
      passDone: false,
      stuckRuns: 0,
    };
    expect(planRun(state, 9 * DAY, 'test')).toEqual({
      startsPass: false,
      resumeAfter: at('evt_a'),
    });
  });
});

describe('what is stored after a run', () => {
  const plan = { startsPass: false, resumeAfter: at('evt_a') };

  it('stores the last event and marks a pass done only when the run stopped complete', () => {
    const started = nextState(
      undefined,
      { startsPass: true },
      7 * DAY,
      result({ last: at('evt_z'), stopped: 'time_limit' }),
      'test',
    );
    expect(started.state).toEqual({
      mode: 'test',
      last: at('evt_z'),
      passStartedAt: 7 * DAY,
      passDone: false,
      stuckRuns: 0,
    });
    const ended = nextState(
      started.state,
      plan,
      7 * DAY + 60,
      result({ last: at('evt_y'), stopped: 'complete' }),
      'test',
    );
    expect(ended.state).toMatchObject({
      last: at('evt_y'),
      passStartedAt: 7 * DAY,
      passDone: true,
    });
  });

  it('counts a run that failed without moving the position, and resets when it moves', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 0,
      passDone: true,
      stuckRuns: 0,
    };
    const same = result({ failed: 1, last: at('evt_a'), reached: at('evt_c') });
    const one = nextState(state, plan, 1, same, 'test');
    expect(one.state.stuckRuns).toBe(1);
    expect(
      nextState(
        one.state,
        plan,
        2,
        result({ failed: 1, last: at('evt_b'), reached: at('evt_c') }),
        'test',
      ).state.stuckRuns,
    ).toBe(0);
    expect(
      nextState(one.state, plan, 2, result({ last: at('evt_a') }), 'test').state.stuckRuns,
    ).toBe(0);
  });

  it('gives up on the failing event after the set number of stuck runs and moves to where the run got to', () => {
    let state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 0,
      passDone: true,
      stuckRuns: 0,
    };
    const same = result({ failed: 1, last: at('evt_a'), reached: at('evt_c') });
    for (let run = 1; run < STUCK_RUNS; run += 1) {
      const out = nextState(state, plan, run, same, 'test');
      expect(out.gaveUp).toBeUndefined();
      state = out.state;
    }
    const last = nextState(state, plan, 99, same, 'test');
    expect(last.gaveUp).toEqual(at('evt_c'));
    expect(last.state).toMatchObject({ last: at('evt_c'), stuckRuns: 0 });
  });

  it('never moves the position back', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a', 2_000),
      passStartedAt: 0,
      passDone: true,
      stuckRuns: 0,
    };
    const out = nextState(state, plan, 1, result({ stopped: 'time_limit' }), 'test');
    expect(out.state.last).toEqual(at('evt_a', 2_000));
  });
});

describe('reading the stored state', () => {
  it('reads what it wrote', () => {
    const state: BackfillState = {
      mode: 'test',
      last: at('evt_a'),
      passStartedAt: 3,
      passDone: false,
      stuckRuns: 2,
    };
    expect(parseState({ ...state })).toEqual(state);
  });

  it.each([
    undefined,
    null,
    'text',
    {},
    { passStartedAt: 1, passDone: true, stuckRuns: 0 },
    { mode: 'staging', passStartedAt: 1, passDone: true, stuckRuns: 0 },
    { mode: 'test', passStartedAt: 'x', passDone: true, stuckRuns: 0 },
    { mode: 'test', passStartedAt: 1, passDone: 'yes', stuckRuns: 0 },
    { mode: 'test', passStartedAt: 1, passDone: true, stuckRuns: -1 },
    { mode: 'test', passStartedAt: 1, passDone: true, stuckRuns: 0, last: { id: '', created: 5 } },
    {
      mode: 'test',
      passStartedAt: 1,
      passDone: true,
      stuckRuns: 0,
      last: { id: 'evt_a', created: 1.5 },
    },
  ])('treats %j as no state, so the next run is a full pass', (stored) => {
    expect(parseState(stored)).toBeUndefined();
  });
});
