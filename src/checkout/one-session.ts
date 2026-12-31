/**
 * One payable Checkout Session per user and subscription price, and none beside an unpaid payment of the payment sheet. Stripe lets two open sessions both be paid, so before a session is made
 * the customer's sessions and subscriptions are read: an open session for the same request is handed out again, one for another request
 * is expired first, and a paid one refuses. Calls that race share an idempotency key when they send the same request; after creating,
 * the sessions are read again, the oldest open one is the only one handed out, and a call withdraws its own session when another is
 * older. Whatever cannot be read or expired ends in a refusal, never in a second payable session.
 */
import { createHash, randomUUID } from 'node:crypto';
import { madeNothing } from '../stripe-fault.js';
import { windowedSessionExpiry } from './session-expiry.js';
import type { CheckoutSessionParams, CheckoutSessionSummary, StripeClient } from './types.js';

/** A subscription in one of these states is one the user already has. */
export const HELD = new Set(['active', 'trialing', 'past_due', 'unpaid', 'paused']);
/** Calls for the same request inside this window, seeing the same sessions and subscriptions, share one idempotency key. */
const WINDOW_MS = 10 * 60 * 1000;
/** A session's creation time is in whole seconds: after this pause every session as old as the new one exists. */
const SETTLE_MS = 1000;
/** A session younger than this may belong to a call that is still answering: another request does not expire it. */
const YOUNG_MS = 60_000;
/** How often, and how long apart, a call whose trial claim was refused looks for the session of the call that holds it. */
const POLLS = 3;
const POLL_MS = 300;

/**
 * How far back the sessions of a customer are read, in seconds. A session can be paid for 24 hours at most, so an older one is expired or
 * complete, and a complete one shows in the subscriptions of the customer. Reading no further keeps a call's cost the same for a user
 * with a long history.
 */
export const SESSION_LOOKBACK_SECONDS = 48 * 3600;

const hash = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

export interface OneSessionInput {
  readonly stripe: StripeClient;
  readonly customer: string;
  /** True when this call has just created the customer: it cannot hold anything yet. */
  readonly newCustomer: boolean;
  readonly uid: string;
  readonly priceId: string;
  /** The other prices of the group this price is in (see `priceGroups`): what the user holds of them counts as holding this price. */
  readonly groupmates?: readonly string[];
  /** Gives back the claim of a replaced session when this price has no trial; left out when there is no trial store. */
  readonly releaseClaim?: ((claimId: string | undefined) => Promise<void>) | undefined;
  /**
   * Optional. When set, a subscription of the payment sheet that waits for its first payment is cancelled once it is this old in milliseconds and no
   * payment has been started on it, instead of answering `payment_pending` until Stripe expires it. Needs `firstPayment` and `cancelUnpaid` on the client.
   */
  readonly abandonedAfterMs?: number | undefined;
  /** Called with the error when reading or cancelling an abandoned subscription failed. The caller logs it; a throw here is ignored. */
  readonly onCancelFailed?: ((error: unknown) => void) | undefined;
  /** The session to make, without any trial. */
  readonly params: CheckoutSessionParams;
  /** The trial of the price, when the config has one. */
  readonly trial?:
    | {
        readonly days: number;
        /** Set when the trial starts without a payment method: what happens at its end if there is still none. */
        readonly withoutCard?: 'cancel' | 'pause' | undefined;
        claim(claimId: string): Promise<boolean>;
        release(claimId: string): Promise<void>;
      }
    | undefined;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** How long the session stays open, in minutes. Not part of the request that decides whether an open session is reused. */
  readonly lifetimeMinutes?: number | undefined;
}

export type OneSessionOutcome =
  | {
      readonly session: Pick<CheckoutSessionSummary, 'url' | 'client_secret' | 'livemode'>;
      readonly reused: boolean;
    }
  | {
      readonly refused: Refusal;
      /** With `already_subscribed`, when the subscription is known: its Stripe status (`active`, `past_due`, `incomplete`, ...). */
      readonly status?: string;
    };

type Refusal = 'already_subscribed' | 'payment_pending' | 'session_conflict';

interface Snapshot {
  /** The sessions the kit made for this price or another price of its group, in any status. */
  readonly sessions: readonly CheckoutSessionSummary[];
  readonly subscriptions: readonly { readonly id: string; readonly status: string }[];
}

const oldestFirst = (a: CheckoutSessionSummary, b: CheckoutSessionSummary): number =>
  a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const openOf = (snapshot: Snapshot): CheckoutSessionSummary[] =>
  snapshot.sessions.filter((session) => session.status === 'open').sort(oldestFirst);

/** True when the user holds the price already: a held subscription, or a completed session whose payment is still being processed. */
function paid({ sessions, subscriptions }: Snapshot): boolean {
  return (
    subscriptions.some((subscription) => HELD.has(subscription.status)) ||
    sessions.some(
      (session) =>
        session.status === 'complete' &&
        subscriptions.some((s) => s.id === session.subscription && s.status === 'incomplete'),
    )
  );
}

/** The Stripe status of the subscription the user holds: a held one, else `incomplete` for a completed session still being processed. */
function heldStatus({ subscriptions }: Snapshot): string {
  return (
    subscriptions.find((subscription) => HELD.has(subscription.status))?.status ?? 'incomplete'
  );
}

/**
 * True while a subscription of the price waits for its first payment and no completed session made it: the payment sheet's, which the
 * buyer can still pay until Stripe expires it after 23 hours. Checkout does not sell beside it.
 */
function pending({ sessions, subscriptions }: Snapshot): boolean {
  return subscriptions.some(
    (s) => s.status === 'incomplete' && !sessions.some((session) => session.subscription === s.id),
  );
}

/**
 * Cancels the subscriptions that wait for a first payment nobody started, when the setting is on. True only when every one of them is cancelled; any
 * doubt (no setting, too young, a payment begun, a failed read or cancel) leaves all as they are and answers false.
 */
async function cancelAbandoned(input: OneSessionInput, snapshot: Snapshot): Promise<boolean> {
  const { abandonedAfterMs } = input;
  const client = input.stripe.subscriptions;
  if (
    abandonedAfterMs === undefined ||
    client.firstPayment === undefined ||
    client.cancelUnpaid === undefined
  )
    return false;
  const waiting = snapshot.subscriptions.filter(
    (s) => s.status === 'incomplete' && !snapshot.sessions.some((c) => c.subscription === s.id),
  );
  try {
    for (const { id } of waiting) {
      const read = await client.firstPayment(id);
      if (
        read.paymentStatus !== 'requires_payment_method' ||
        input.now() - read.created * 1000 < abandonedAfterMs
      )
        return false;
    }
    for (const { id } of waiting) await client.cancelUnpaid(id);
  } catch (error) {
    try {
      input.onCancelFailed?.(error);
    } catch {
      /* a failing log never changes the answer */
    }
    return false;
  }
  return waiting.length > 0;
}

/** Rejects when Stripe cannot be read or a session cannot be expired: the caller then hands out nothing. */
export async function oneSession(input: OneSessionInput): Promise<OneSessionOutcome> {
  const { stripe, customer, priceId, trial } = input;
  const withoutCard = trial?.withoutCard;
  // a trial without a card is another request than the same trial with one: its open session is not handed out again
  const request = hash(withoutCard === undefined ? input.params : [input.params, withoutCard]);
  const refused = (code: Refusal, status?: string): OneSessionOutcome => ({
    refused: code,
    ...(status === undefined ? {} : { status }),
  });

  /** The price and the other prices of its group: the user holds the price when they hold any of these. */
  const group = [priceId, ...(input.groupmates ?? [])];
  const look = async (): Promise<Snapshot> => {
    const [sessions, ...lists] = await Promise.all([
      stripe.checkout.sessions.list({
        customer,
        created: { gte: Math.floor(input.now() / 1000) - SESSION_LOOKBACK_SECONDS },
      }),
      ...group.map((price) => stripe.subscriptions.list({ customer, price })),
    ]);
    const known = new Set<string>();
    return {
      sessions: sessions.filter(
        (session) =>
          session.mode !== 'payment' && group.includes(session.metadata?.['kitPriceId'] ?? ''),
      ),
      subscriptions: lists.flat().filter((s) => !known.has(s.id) && known.add(s.id)),
    };
  };

  /** Expires a session. `paid` when it was completed first; rejects when it may still be payable. */
  const close = async (id: string): Promise<'closed' | 'paid'> => {
    try {
      await stripe.checkout.sessions.expire(id);
      return 'closed';
    } catch (error) {
      const status = (await look()).sessions.find((session) => session.id === id)?.status;
      if (status === 'complete') return 'paid';
      if (status === 'expired') return 'closed';
      throw error;
    }
  };

  const empty: Snapshot = { sessions: [], subscriptions: [] };
  let first = input.newCustomer ? empty : await look();
  if (paid(first)) return refused('already_subscribed', heldStatus(first));
  if (pending(first)) {
    if (!(await cancelAbandoned(input, first))) return refused('payment_pending');
    // read again: a payment may have been made meanwhile, and the user may have started another call
    first = await look();
    if (paid(first)) return refused('already_subscribed', heldStatus(first));
    if (pending(first)) return refused('payment_pending');
  }

  const open = openOf(first);
  const same = open.find((session) => session.metadata?.['kitRequest'] === request);
  // While a call that runs now may still be answering, nothing is expired and nothing is handed out, unless the one open session is
  // the one this request asks for: otherwise this call could take away the url another is handing out, or hand out one it withdraws.
  const young = (session: CheckoutSessionSummary) =>
    input.now() - session.created * 1000 < YOUNG_MS;
  const onlySame = open.length === 1 && same !== undefined;
  if (!onlySame && open.some(young)) return refused('session_conflict');
  let trialCarried = false;
  let carriedId: string | undefined;
  /** The old sessions whose trial mark was cleared, and whether each is closed. */
  const cleared: { id: string; mark: string; closed: boolean }[] = [];
  try {
    for (const session of open) {
      if (session === same) continue;
      // A trial goes with the replacement, at any price of the group: the claim stays, and the old session no longer gives it back
      // when it expires.
      if (
        trial !== undefined &&
        session.metadata?.['trialPriceId'] !== undefined &&
        same === undefined
      ) {
        // only the price mark is cleared: the claim id stays readable, for a repeat of this call
        const entry = { id: session.id, mark: session.metadata['trialPriceId'], closed: false };
        await stripe.checkout.sessions.update(session.id, { metadata: { trialPriceId: '' } });
        carriedId ??= session.metadata['trialClaimId'] || undefined;
        cleared.push(entry);
        trialCarried = true;
        const result = await close(session.id);
        entry.closed = true;
        if (result === 'paid') return refused('already_subscribed');
        continue;
      }
      if ((await close(session.id)) === 'paid') return refused('already_subscribed');
      // This price has no trial to carry: the claim of the closed session goes back now, not only when its webhook arrives.
      if (trial === undefined && session.metadata?.['trialPriceId'] !== undefined)
        await input
          .releaseClaim?.(session.metadata['trialClaimId'] || undefined)
          .catch(() => undefined);
    }
  } catch (error) {
    // A session that is still open gets its mark back, so that it gives the trial back if it expires unused; a claim that no open
    // session carries is released.
    for (const entry of cleared.filter((e) => !e.closed))
      await stripe.checkout.sessions
        .update(entry.id, { metadata: { trialPriceId: entry.mark } })
        .catch(() => undefined);
    if (carriedId !== undefined && cleared.every((e) => e.closed))
      await trial?.release(carriedId).catch(() => undefined);
    throw error;
  }
  if (same !== undefined) return { session: same, reused: true };

  let claimed = false;
  const ownId = randomUUID();
  if (trial !== undefined && !trialCarried) claimed = await trial.claim(ownId);
  /** The claim the new session carries: this call's, or the one of the session it replaces. */
  const claimId = claimed ? ownId : carriedId;
  let created: { readonly id: string } | undefined;
  // True from the moment the create call is sent until Stripe is known to have rejected it: a session may exist and carry the claim.
  let mayExist = false;
  /** The claim of the replaced session, when no session made by this call can carry it. */
  const giveBackCarried = async (): Promise<void> => {
    if (trialCarried && carriedId !== undefined && created === undefined && !mayExist)
      await trial?.release(carriedId).catch(() => undefined);
  };
  try {
    if (trial !== undefined && !trialCarried && !claimed && first.sessions.length === 0) {
      // Another call may hold the claim and be making its session right now (a double tap): look for it before making one without the trial.
      for (let i = 0; i < POLLS; i += 1) {
        await input.sleep(POLL_MS);
        const now = await look();
        if (pending(now)) return refused('payment_pending');
        const other = openOf(now).find((s) => s.metadata?.['kitRequest'] === request);
        if (other !== undefined) return { session: other, reused: true };
      }
    }
    const days = trial !== undefined && (claimed || trialCarried) ? trial.days : undefined;
    const params: CheckoutSessionParams = {
      ...input.params,
      metadata: {
        ...input.params.metadata,
        kitPriceId: priceId,
        kitRequest: request,
        // The session that carries the trial says so, so that the claim can be given back if it expires unused.
        ...(days === undefined ? {} : { trialPriceId: priceId }),
        ...(days === undefined || claimId === undefined ? {} : { trialClaimId: claimId }),
      },
      subscription_data: {
        metadata: input.params.subscription_data?.metadata ?? {},
        ...(days === undefined ? {} : { trial_period_days: days }),
        ...(days === undefined || withoutCard === undefined
          ? {}
          : { trial_settings: { end_behavior: { missing_payment_method: withoutCard } } }),
      },
      ...(days === undefined || withoutCard === undefined
        ? {}
        : { payment_method_collection: 'if_required' as const }),
    };
    const nowMs = input.now();
    const sent: CheckoutSessionParams =
      input.lifetimeMinutes === undefined
        ? params
        : {
            ...params,
            expires_at: windowedSessionExpiry(nowMs, input.lifetimeMinutes, WINDOW_MS),
          };
    const idempotencyKey = `kit-cs-${hash([
      input.uid,
      params,
      Math.floor(nowMs / WINDOW_MS),
      first.sessions.map((session) => session.id).sort(),
      first.subscriptions.map((subscription) => subscription.id).sort(),
    ])}`;
    try {
      mayExist = true;
      created = await stripe.checkout.sessions.create(sent, { idempotencyKey });
    } catch (error) {
      const refusedRequest = madeNothing(error);
      mayExist = !refusedRequest;
      // Stripe refuses a key that another request is using right now: that request may have made the session.
      const snapshot = await look();
      const [winner] = openOf(snapshot);
      // A claim, this call's own or a carried one, goes back only when Stripe rejected the request and no session carries it. After any other
      // failure, a key in use included, Stripe may have made the session or the other call may still make it, and it would carry the claim: it is
      // kept, so that no second trial can follow.
      const giveBackOwn = async (): Promise<void> => {
        const carried = snapshot.sessions.some((s) => s.metadata?.['trialClaimId'] === ownId);
        if (claimed && refusedRequest && !carried)
          await trial?.release(ownId).catch(() => undefined);
      };
      if (winner?.metadata?.['kitRequest'] === request && !paid(snapshot) && !pending(snapshot)) {
        await giveBackOwn();
        return { session: winner, reused: true };
      }
      await giveBackCarried();
      await giveBackOwn();
      if (paid(snapshot)) return refused('already_subscribed', heldStatus(snapshot));
      if (pending(snapshot)) return refused('payment_pending');
      throw error;
    }

    await input.sleep(SETTLE_MS);
    const after = await look();
    const mine = after.sessions.find((session) => session.id === created?.id);
    if (paid(after) || mine?.status === 'complete') {
      if (mine?.status === 'open') await close(mine.id);
      return refused('already_subscribed', paid(after) ? heldStatus(after) : undefined);
    }
    if (pending(after)) {
      // the payment sheet made its subscription while this session was being made: this session is withdrawn
      if (mine?.status !== 'expired' && (await close(created.id)) === 'paid')
        return refused('already_subscribed');
      return refused('payment_pending');
    }
    if (mine === undefined) {
      // The list does not show the session just made: it is not handed out, and it is expired so that it cannot be paid.
      await close(created.id);
      throw new Error('the new session is not listed');
    }
    if (mine.status !== 'open') return refused('session_conflict');
    const [winner = mine] = openOf(after);
    if (winner.id === mine.id) return { session: mine, reused: false };
    // An older session is the one to pay. This call withdraws its own, and never touches another call's session here.
    if ((await close(mine.id)) === 'paid') return refused('already_subscribed');
    return winner.metadata?.['kitRequest'] === request
      ? { session: winner, reused: true }
      : refused('session_conflict');
  } catch (error) {
    if (claimed && created === undefined && !mayExist)
      await trial?.release(ownId).catch(() => undefined);
    await giveBackCarried();
    throw error;
  }
}
