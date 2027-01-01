/**
 * Where the scheduled backfill goes on. One document holds the position of the run before, so a large backlog is worked through over several
 * runs instead of starting from the same place each time. It holds an event id, its creation second and counters, never an event body.
 * A full pass from the oldest event starts once a day, and an event that fails run after run is given up on, so it cannot hold the position
 * for ever: the full pass lists it again while Stripe still keeps it.
 */
import type { BackfillResult, EventPosition } from '@dacks_developer/stripe-firestore-sync-kit/lib';
import type { StripeKeyMode } from '../api-key.js';
import type { KitDatabase } from './wire.js';

export const BACKFILL_STATE_COLLECTION = 'stripeBackfillState';
const BACKFILL_STATE_ID = 'position';
/** A full pass starts again this long after the last one began, once that one has ended. */
export const PASS_EVERY_MS = 86_400_000;
/** Runs in a row that fail on the same event before the position moves past it. */
export const STUCK_RUNS = 3;

export interface BackfillState {
  /** The mode of the key that wrote this state: a run with a key of the other mode ignores it. */
  readonly mode: StripeKeyMode;
  /** Where the run before got to: the next run starts after it. */
  readonly last?: EventPosition;
  /** When the current full pass began, in milliseconds. */
  readonly passStartedAt: number;
  /** Whether the current full pass reached the newest event. */
  readonly passDone: boolean;
  /** Runs in a row that failed and did not move the position. */
  readonly stuckRuns: number;
}

export interface RunPlan {
  readonly startsPass: boolean;
  readonly resumeAfter?: EventPosition;
}

const whole = (value: unknown, least: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least;

/** The stored fields as a state, or undefined when they are not one: the next run then makes a full pass. */
export function parseState(stored: unknown): BackfillState | undefined {
  if (typeof stored !== 'object' || stored === null) return undefined;
  const data = stored as Record<string, unknown>;
  const { mode, last, passStartedAt, passDone, stuckRuns } = data;
  if (mode !== 'live' && mode !== 'test') return undefined;
  if (!whole(passStartedAt, 0) || typeof passDone !== 'boolean' || !whole(stuckRuns, 0)) {
    return undefined;
  }
  if (last === undefined) return { mode, passStartedAt, passDone, stuckRuns };
  if (typeof last !== 'object' || last === null) return undefined;
  const { id, created } = last as Record<string, unknown>;
  if (typeof id !== 'string' || id === '' || !whole(created, 0)) return undefined;
  return { mode, last: { id, created }, passStartedAt, passDone, stuckRuns };
}

/** A state written under a key of the other mode is not used: test and live events are separate lists. */
export function planRun(
  state: BackfillState | undefined,
  now: number,
  mode: StripeKeyMode,
): RunPlan {
  if (state === undefined || state.mode !== mode) return { startsPass: true };
  if (state.passDone && now - state.passStartedAt >= PASS_EVERY_MS) return { startsPass: true };
  return state.last === undefined
    ? { startsPass: false }
    : { startsPass: false, resumeAfter: state.last };
}

/** The state to store after a run, and the event it gave up on when it moved past a failing one. */
export function nextState(
  state: BackfillState | undefined,
  plan: RunPlan,
  now: number,
  result: BackfillResult,
  mode: StripeKeyMode,
): { state: BackfillState; gaveUp?: EventPosition } {
  const before = plan.startsPass ? undefined : state;
  const finished = result.stopped === 'complete' || result.stopped === 'retention_limit';
  const previous = before?.last;
  const last = result.last ?? previous;
  const moved = last?.id !== previous?.id || last?.created !== previous?.created;
  const stuckRuns = result.failed > 0 && !moved ? (before?.stuckRuns ?? 0) + 1 : 0;
  const passStartedAt = plan.startsPass ? now : (state?.passStartedAt ?? now);
  const passDone = (before?.passDone ?? false) || finished;
  if (stuckRuns >= STUCK_RUNS && result.reached !== undefined) {
    return {
      state: { mode, last: result.reached, passStartedAt, passDone, stuckRuns: 0 },
      gaveUp: result.reached,
    };
  }
  return {
    state: { mode, ...(last === undefined ? {} : { last }), passStartedAt, passDone, stuckRuns },
  };
}

const refOf = (db: KitDatabase) => db.collection(BACKFILL_STATE_COLLECTION).doc(BACKFILL_STATE_ID);

export async function readState(db: KitDatabase): Promise<BackfillState | undefined> {
  const ref = refOf(db);
  return parseState((await db.runTransaction((transaction) => transaction.get(ref))).data());
}

export async function writeState(db: KitDatabase, state: BackfillState): Promise<void> {
  const ref = refOf(db);
  await db.runTransaction((transaction) => {
    transaction.set(ref, { ...state });
    return Promise.resolve();
  });
}
