import { checkedCustomerMetadata, type CustomerMetadata } from '../customers/extra-metadata.js';
import { randomUUID } from 'node:crypto';
import { groupTrial } from '../checkout/group-trials.js';
import {
  checkedPriceGroups,
  checkedQuantities,
  type CustomerEmail,
  groupmates,
  ensureCustomer,
  isMissingCustomer,
  replaceDeletedCustomer,
} from '../checkout/create-session.js';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import { faultEntry, isRejectedByStripe, madeNothing } from '../stripe-fault.js';
import type { CheckoutMode, CustomerStore, TrialStore } from '../checkout/types.js';
import { subscriptionIdempotencyKey, taxAddressHash } from './subscription-key.js';
import { closeCheckout } from './close-checkout.js';
import { endUnpaid } from './end-unpaid.js';
import type {
  SubscriptionSheetStripeClient,
  SubscriptionSheetSubscription,
} from './subscription-types.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedStore, isErased } from '../erasure/is-erased.js';
import { isUserId } from '../user-id.js';
import { answerRefusal, clientMode } from '../mode.js';

/** Fixed answers. A refusal carries one of these codes and nothing else: no message, no value from the request. */
export type SubscriptionSheetErrorCode =
  | 'unauthenticated'
  /** The user was erased: the sign-in token is older than the erasure. */
  | 'user_erased'
  | 'invalid_request'
  | 'price_not_allowed'
  | 'price_not_supported'
  | 'already_subscribed'
  /** A subscription to another price of the same price group waits for its first payment. */
  | 'payment_pending'
  /** Automatic tax is on and the customer has no address Stripe can calculate tax for. Nothing was made. */
  | 'tax_location_invalid'
  | 'upstream_error'
  /** Stripe refused the call in a way that trying again cannot fix: a revoked key, a key without the permission, or a request Stripe will not accept. */
  | 'upstream_rejected'
  | 'live_mode_refused'
  | 'mode_mismatch';

/**
 * What the mobile app receives, and nothing else. `clientSecret` is the secret of the first invoice's payment intent (`intentType` `payment`), or, when the
 * first invoice is free because the user gets a trial, the secret of the pending setup intent (`intentType` `setup`): the app passes it to the platform
 * payment sheet as a payment intent or a setup intent secret. The function does not grant access: the subscription sync does, when the subscription becomes active.
 */
export type SubscriptionSheetResult =
  | {
      readonly ok: true;
      readonly clientSecret: string;
      readonly intentType: 'payment' | 'setup';
      /** The secret of an ephemeral key for the user's own customer. */
      readonly ephemeralKeySecret: string;
      readonly customerId: string;
    }
  | { readonly ok: false; readonly code: SubscriptionSheetErrorCode };

/** A log line: a fixed code. Never a user id, price, customer, subscription, key or message. */
export interface SubscriptionSheetLogEntry {
  readonly code:
    | SubscriptionSheetErrorCode
    | 'subscription_sheet_created'
    | 'subscription_sheet_reused'
    | 'unpaid_end_failed';
  /** For a failed Stripe call: the class of the error (for example `StripePermissionError`), never its message. */
  readonly errorClass?: string;
  /** For a failed Stripe call: the code Stripe gave, when it is a short plain token. */
  readonly errorCode?: string;
}

export interface SubscriptionSheetConfigInput {
  readonly stripe: SubscriptionSheetStripeClient;
  /** The user-id to customer mapping. The customer is created or reused through it, as Checkout does. */
  readonly store: CustomerStore;
  /**
   * The price allowlist: each price id the kit may sell, with the mode it is sold in. The same map can be shared with the Checkout config. Only a price sold in
   * `subscription` mode can be used here; a price sold in `payment` mode is refused with `price_not_supported`.
   */
  readonly prices: Readonly<Record<string, CheckoutMode>>;
  /** Optional. The quantity of each price, chosen by the server: a whole number from 1 to 10000. A price without an entry is sold with a quantity of one. The request cannot set it. */
  readonly quantities?: Readonly<Record<string, number>>;
  /**
   * Optional. The trial of each price in whole days from 1 to 730, chosen by the server. It needs `trials`: each user gets the trial of a price once, the same
   * store and rule as for Checkout.
   */
  readonly trialDays?: Readonly<Record<string, number>>;
  /** Required when `trialDays` is set. */
  readonly trials?: TrialStore;
  /**
   * Optional. A name mapped to two or more price ids, held as one: a subscription or open session of another price of the group
   * counts. With `trials`, a user gets one trial for the whole group, and a claim already stored for any price of the group is honoured. Give the
   * checkout function the same value.
   */
  readonly priceGroups?: Readonly<Record<string, readonly string[]>>;
  /**
   * Optional, off by default; it acts only with `priceGroups`. `true` lets a call end the user's subscription to another price of the group that
   * still waits for its first payment, instead of answering `payment_pending`. The payment is read again first: a subscription whose payment has
   * been started is left, and so is a paid, active or trialing one. A sheet still open for the ended subscription can no longer pay. The Stripe
   * client needs `subscriptions.cancelUnpaid`. Any other value than `true` or `false` is refused.
   */
  readonly endUnpaidForAnotherPrice?: boolean;
  /** Optional. Metadata added to each customer the kit creates, beside `firebaseUid`; give every function that creates customers the same value. */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional, off by default. `true` creates each subscription with Stripe automatic tax turned on ([Stripe Tax for subscriptions](https://docs.stripe.com/tax/subscriptions)).
   * Stripe then needs a customer address it can tax: a customer without one is refused with `tax_location_invalid`, and a trial claim taken for the call is given back.
   * A subscription that is still waiting for its first payment is reused as it was made. Any other value than `true` or `false` is refused.
   */
  readonly automaticTax?: boolean;
  /**
   * Optional. Decides the email of a customer this function creates: it gets the user id and answers an email address, or nothing for a customer with no
   * email. The customer is made with the metadata only and the email is then set by an update, only when the customer has none; a failed update never stops
   * the sheet. It is asked only when a customer is made, and an email is never used to find or link a customer. An answer that is not an email address, or a
   * function that fails, answers `upstream_error` before Stripe is called. Give it the same function as the Checkout config.
   */
  readonly customerEmail?: CustomerEmail;
  /**
   * Optional. The erased-user store the erasure writes to. A user it marks is refused with `user_erased`, before anything is made and again before
   * anything is handed out, so a sign-in token issued before the erasure cannot start a payment. Without it nobody is refused for this.
   */
  readonly erased?: ErasedUserStore | false;
  /** The clock in milliseconds, for the idempotency window. Tests replace it. */
  readonly now?: () => number;
  /** Waits this many milliseconds. Tests replace it. */
  readonly sleep?: (ms: number) => Promise<void>;
  readonly log?: (entry: SubscriptionSheetLogEntry) => void;
}

export type SubscriptionSheetConfig = SubscriptionSheetConfigInput;

/** What the caller supplies. `uid` is the verified user id from the platform's sign-in, never from the request data. Nothing else of the request is read. */
export interface SubscriptionSheetRequest {
  readonly uid: string | undefined;
  readonly priceId: unknown;
}

const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
const MAX_TRIAL_DAYS = 730;
/** When the trial claim is refused and the user has no subscription yet, the call looks again this many times, this far apart, for the one a first call is creating. */
const POLLS = 4;
const POLL_MS = 400;
/** A subscription in one of these states is one the user already has. A `trialing` one is too, unless its setup intent is still pending (see below). */
const HELD = new Set(['active', 'past_due', 'unpaid', 'paused']);

/** Whether Stripe refused the create call because the customer has no address it can calculate tax for (a 400 `customer_tax_location_invalid`). */
function isTaxLocationFault(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const e = error as { statusCode?: unknown; code?: unknown; raw?: { code?: unknown } };
  return e.statusCode === 400 && (e.code ?? e.raw?.code) === 'customer_tax_location_invalid';
}

/** Checks the config and copies the allowlist, so editing the list passed in later cannot widen it. */
export function defineSubscriptionSheetConfig(
  input: SubscriptionSheetConfigInput,
): SubscriptionSheetConfig {
  const stripe = input.stripe as Partial<SubscriptionSheetStripeClient> | undefined;
  if (
    typeof stripe?.customers?.create !== 'function' ||
    typeof stripe.prices?.retrieve !== 'function' ||
    typeof stripe.ephemeralKeys?.create !== 'function' ||
    typeof stripe.subscriptions?.list !== 'function' ||
    typeof stripe.subscriptions.retrieve !== 'function' ||
    typeof stripe.subscriptions.create !== 'function'
  ) {
    throw new TypeError(
      'stripe must provide customers.create, prices.retrieve, ephemeralKeys.create and subscriptions.list, retrieve and create',
    );
  }
  const sessions = stripe.checkout?.sessions;
  if (
    typeof sessions?.list !== 'function' ||
    typeof sessions.expire !== 'function' ||
    typeof sessions.update !== 'function'
  ) {
    throw new TypeError('stripe must also provide checkout.sessions.list, expire and update');
  }
  const store = input.store as Partial<CustomerStore> | undefined;
  if (typeof store?.get !== 'function' || typeof store.putIfAbsent !== 'function') {
    throw new TypeError('store must provide get and putIfAbsent');
  }
  const entries = Object.entries(input.prices as Readonly<Record<string, unknown>>);
  if (entries.length === 0) throw new TypeError('prices must list at least one price id');
  const prices: Record<string, CheckoutMode> = {};
  for (const [id, mode] of entries) {
    if (!PRICE_ID.test(id) || (mode !== 'payment' && mode !== 'subscription')) {
      throw new TypeError('prices must map price ids (price_...) to payment or subscription');
    }
    prices[id] = mode;
  }
  assertErasedStore(input.erased);
  if (input.customerEmail !== undefined && typeof input.customerEmail !== 'function')
    throw new TypeError('customerEmail must be a function');
  const customerMetadata = checkedCustomerMetadata(input.customerMetadata);
  const quantities = checkedQuantities(input.quantities);
  const priceGroups = checkedPriceGroups(input.priceGroups);
  let trialDays: Record<string, number> | undefined;
  if (input.trialDays !== undefined) {
    const given: unknown = input.trialDays;
    if (typeof given !== 'object' || given === null || Array.isArray(given)) {
      throw new TypeError('trialDays must map price ids to whole numbers of days from 1 to 730');
    }
    trialDays = {};
    for (const [id, days] of Object.entries(given)) {
      if (
        !PRICE_ID.test(id) ||
        prices[id] !== 'subscription' ||
        typeof days !== 'number' ||
        !Number.isInteger(days) ||
        days < 1 ||
        days > MAX_TRIAL_DAYS
      ) {
        throw new TypeError(
          'trialDays must map subscription price ids to whole numbers of days from 1 to 730',
        );
      }
      trialDays[id] = days;
    }
    const trials = input.trials as Partial<TrialStore> | undefined;
    if (
      Object.keys(trialDays).length > 0 &&
      (typeof trials?.claim !== 'function' || typeof trials.releaseClaim !== 'function')
    ) {
      throw new TypeError(
        'a price with trialDays needs a trials store that provides claim and releaseClaim',
      );
    }
  }
  if (input.automaticTax !== undefined && typeof input.automaticTax !== 'boolean')
    throw new TypeError('automaticTax must be true or false');
  if (
    input.endUnpaidForAnotherPrice !== undefined &&
    typeof input.endUnpaidForAnotherPrice !== 'boolean'
  )
    throw new TypeError('endUnpaidForAnotherPrice must be true or false');
  if (
    input.endUnpaidForAnotherPrice === true &&
    typeof stripe.subscriptions.cancelUnpaid !== 'function'
  )
    throw new TypeError('endUnpaidForAnotherPrice needs stripe.subscriptions.cancelUnpaid');
  return {
    ...input,
    ...(customerMetadata === undefined ? {} : { customerMetadata }),
    ...(quantities === undefined ? {} : { quantities }),
    ...(priceGroups === undefined ? {} : { priceGroups }),
    ...(trialDays === undefined ? {} : { trialDays }),
    prices,
  };
}

/**
 * Builds the subscription payment sheet function for a mobile app: for a signed-in user it creates (or reuses) the customer mapped to that user, creates a
 * subscription to an allowlisted recurring price with `payment_behavior` `default_incomplete`, creates an ephemeral key, and returns the client secret of the
 * first payment (or of the setup intent when a trial makes the first invoice free), the key secret and the customer id, and nothing else.
 *
 * The price, quantity and trial come from the Stripe price and the config, never from the request. A user who holds a subscription to the price is refused with
 * `already_subscribed`; one that still waits for a payment method is reused, so the same user and price twice gives one subscription. The function never grants
 * access: the subscription sync does. A trial is claimed in the trial store before the subscription is created and released when Stripe rejects the create call.
 */
export function createSubscriptionSheet(
  input: SubscriptionSheetConfigInput,
): (request: SubscriptionSheetRequest) => Promise<SubscriptionSheetResult> {
  const config = defineSubscriptionSheetConfig(input);
  const stripeMode = clientMode(config.stripe);
  const now = config.now ?? Date.now;
  const sleep =
    config.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  const say = (entry: SubscriptionSheetLogEntry): void => {
    try {
      config.log?.(entry);
    } catch {
      /* a failing logger never changes an answer */
    }
  };
  // A failed end of an unpaid subscription changes no answer; the log says why it did nothing, for example a key without the permission.
  const unpaidEndFailed = (error: unknown): void => {
    say({ code: 'unpaid_end_failed', ...faultEntry(error) });
  };
  const refuse = (code: SubscriptionSheetErrorCode, error?: unknown): SubscriptionSheetResult => {
    say({ code, ...(error === undefined ? {} : faultEntry(error)) });
    return { ok: false, code };
  };
  const secretOf = (
    subscription: SubscriptionSheetSubscription,
  ): { readonly secret: string; readonly type: 'payment' | 'setup' } | undefined => {
    const invoice: unknown = subscription.invoiceClientSecret;
    if (typeof invoice === 'string' && invoice !== '') return { secret: invoice, type: 'payment' };
    const setup: unknown = subscription.setupClientSecret;
    if (typeof setup === 'string' && setup !== '') return { secret: setup, type: 'setup' };
    return undefined;
  };

  return async (request) => {
    const uid: unknown = request.uid;
    if (!isUserId(uid)) return refuse('unauthenticated');

    const priceId: unknown = request.priceId;
    if (typeof priceId !== 'string' || priceId === '') return refuse('invalid_request');
    const mode = Object.hasOwn(config.prices, priceId) ? config.prices[priceId] : undefined;
    if (mode === undefined) return refuse('price_not_allowed');
    if (mode !== 'subscription') return refuse('price_not_supported');
    const quantity =
      config.quantities !== undefined && Object.hasOwn(config.quantities, priceId)
        ? (config.quantities[priceId] ?? 1)
        : 1;
    const trialDays =
      config.trialDays !== undefined && Object.hasOwn(config.trialDays, priceId)
        ? config.trialDays[priceId]
        : undefined;

    let claimed = false;
    let claimId: string | undefined; // the id of the claim, when this call holds one
    let createSent = false; // after that, only a rejection by Stripe shows that no subscription was made
    try {
      if (await isErased(config.erased, uid)) return refuse('user_erased');
      const price = await config.stripe.prices.retrieve(priceId);
      const priceLive: unknown = price?.livemode;
      const priceRefused = price === null ? undefined : answerRefusal(priceLive, stripeMode);
      if (priceRefused !== undefined) return refuse(priceRefused); // fail closed: only the exact mode of the key
      const active: unknown = price?.active;
      if (price === null || active !== true) return refuse('price_not_supported');
      if (price.recurring === null || price.recurring.usage_type === 'metered') {
        return refuse('price_not_supported'); // a one-off price has no subscription, and a metered price takes no quantity
      }

      let { customerId } = await ensureCustomer(config, uid);
      const isOwn = (s: SubscriptionSheetSubscription): boolean =>
        s.customerId === customerId && s.priceIds.includes(priceId) && s.firebaseUid === uid;
      const listed = () =>
        config.stripe.subscriptions.list({ customer: customerId, price: priceId });
      let existing = await listed();
      if (existing.some((s) => HELD.has(s.status))) return refuse('already_subscribed');
      // Prices of one group are held as one, as in Checkout. A subscription to another of them is never reused for this price.
      const mates = groupmates(config.priceGroups, priceId);
      const mateRefusal = async (
        except?: string,
      ): Promise<'already_subscribed' | 'payment_pending' | undefined> => {
        const lists = await Promise.all(
          mates.map((price) => config.stripe.subscriptions.list({ customer: customerId, price })),
        );
        const others = lists.flat().filter((s) => s.id !== except);
        if (others.some((s) => HELD.has(s.status) || s.status === 'trialing'))
          return 'already_subscribed';
        return others.some((s) => s.status === 'incomplete') ? 'payment_pending' : undefined;
      };
      let held = await mateRefusal();
      if (held === 'payment_pending' && config.endUnpaidForAnotherPrice === true) {
        const { subscriptions } = config.stripe;
        await endUnpaid({
          subscriptions,
          stripeMode,
          customerId,
          uid,
          prices: mates,
          onFailed: unpaidEndFailed,
        });
        held = await mateRefusal(); // one that is still there refuses, so two are never payable at once
      }
      if (held !== undefined) return refuse(held);

      // No Checkout Session of the price may stay payable beside the subscription of this sheet.
      const forPrice = () => ({
        stripe: config.stripe,
        customer: customerId,
        priceId,
        groupmates: mates,
        now,
      });
      const closeBefore = () => {
        const makesNew = !existing.some(
          (s) => s.status === 'incomplete' || s.status === 'trialing',
        );
        return closeCheckout({
          ...forPrice(),
          takeTrial: makesNew && trialDays !== undefined && config.trials !== undefined,
          // A price without a trial takes none over: the claim of a session it closes goes back.
          release:
            trialDays === undefined && config.trials !== undefined
              ? groupTrial(config.trials, uid, priceId, mates).release
              : undefined,
        });
      };
      let before;
      try {
        before = await closeBefore();
      } catch (error) {
        // The list of a deleted customer's subscriptions is empty without an error: this is the first call that says so.
        if (!isMissingCustomer(error)) throw error;
        const replacement = await replaceDeletedCustomer(config, uid, customerId);
        if (replacement === undefined) throw error;
        customerId = replacement.customerId;
        existing = await listed();
        if (existing.some((s) => HELD.has(s.status))) return refuse('already_subscribed');
        const replacementHeld = await mateRefusal();
        if (replacementHeld !== undefined) return refuse(replacementHeld);
        before = await closeBefore(); // once: a second failure is answered as it is
      }
      if (before.paid) return refuse('already_subscribed');
      claimed = before.trialTaken; // the claim of the expired session is now this call's
      claimId = before.trialClaimId;

      // Reuse a subscription still waiting for a payment method: an incomplete one, or a trialing one with a pending setup intent. A trialing one without it is held.
      const waiting = async (
        list: typeof existing,
      ): Promise<SubscriptionSheetSubscription | 'held' | undefined> => {
        for (const candidate of list) {
          if (candidate.status !== 'incomplete' && candidate.status !== 'trialing') continue;
          const read = await config.stripe.subscriptions.retrieve(candidate.id);
          if (read === null || !isOwn(read)) continue; // not this user's subscription to this price: never reused
          if (candidate.status === 'trialing' && secretOf(read)?.type !== 'setup') return 'held';
          return read;
        }
        return undefined;
      };
      let reusable = await waiting(existing);
      if (
        !claimed &&
        reusable === undefined &&
        trialDays !== undefined &&
        config.trials !== undefined
      ) {
        const ownId = randomUUID();
        claimed = await groupTrial(config.trials, uid, priceId, mates).claim(ownId);
        if (claimed) claimId = ownId;
        // A refused claim with no subscription of the user yet means that a first call (a double tap) holds the claim and is creating the subscription right
        // now, or that the trial went with a Checkout session that never finished. Look again a few times: reusing the first call's subscription keeps a double
        // tap from failing, and giving up waiting falls back to a subscription without the trial.
        for (
          let i = 0;
          i < POLLS && !claimed && existing.length === 0 && reusable === undefined;
          i += 1
        ) {
          await sleep(POLL_MS);
          existing = await listed();
          if (existing.some((s) => HELD.has(s.status))) return refuse('already_subscribed');
          const polled = await mateRefusal();
          if (polled !== undefined) return refuse(polled);
          reusable = await waiting(existing);
        }
      }
      if (reusable === 'held') return refuse('already_subscribed');
      let subscription: SubscriptionSheetSubscription;
      let trialMade = false; // this call's create took the trial
      const reused = reusable !== undefined;
      if (reusable !== undefined) subscription = reusable;
      else {
        // Stripe saves a tax refusal under the key, so the key follows the address. Read before the create call: a failed read gives the trial claim back.
        const customer =
          config.automaticTax === true
            ? await config.stripe.customers.retrieve?.(customerId)
            : undefined;
        createSent = true;
        subscription = await config.stripe.subscriptions.create(
          {
            customer: customerId,
            items: [{ price: priceId, quantity }],
            payment_behavior: 'default_incomplete',
            payment_settings: { save_default_payment_method: 'on_subscription' },
            metadata: { firebaseUid: uid },
            ...(config.automaticTax === true ? { automatic_tax: { enabled: true as const } } : {}),
            // The trial starts now, before any card: if none is added, Stripe cancels at its end and does not bill.
            ...(claimed && trialDays !== undefined
              ? {
                  trial_period_days: trialDays,
                  trial_settings: { end_behavior: { missing_payment_method: 'cancel' as const } },
                }
              : {}),
          },
          {
            idempotencyKey: subscriptionIdempotencyKey(
              uid,
              priceId,
              now(),
              existing.map((s) => s.id),
              claimed,
              customerId,
              config.automaticTax === true,
              customer === undefined ? undefined : taxAddressHash(customer),
            ),
          },
        );
        trialMade = claimed && trialDays !== undefined;
        claimed = false; // the subscription exists: the trial is used, whatever happens next; a retry reuses this subscription
      }
      const subLive: unknown = subscription.livemode;
      const subRefused = answerRefusal(subLive, stripeMode);
      if (subRefused !== undefined) return refuse(subRefused);
      if (!isOwn(subscription)) return refuse('upstream_error');
      const found = secretOf(subscription);
      if (found === undefined) return refuse('upstream_error');
      // Look again: a Checkout Session may have been made, or paid, while this subscription was.
      const after = await closeCheckout({ ...forPrice(), takeTrial: false });
      const another = (s: { readonly id: string; readonly status: string }) =>
        s.id !== subscription.id && HELD.has(s.status);
      if (after.paid || after.subscriptions.some(another)) return refuse('already_subscribed');
      // This call may end the subscription it made, and only that one: never one it reused, one a repeated request handed to it, or one whose payment
      // has started (the ending is refused then). A call that made one that a repeated request was then handed can still end it.
      const endOwn = async (): Promise<void> => {
        if (
          !reused &&
          subscription.replayed !== true &&
          subscription.status === 'incomplete' &&
          config.stripe.subscriptions.cancelUnpaid !== undefined
        ) {
          await config.stripe.subscriptions.cancelUnpaid(subscription.id).catch(unpaidEndFailed);
        }
      };
      // A trial that this call made and nobody got is ended too, and given back: left alone it would stay payable, and hold a group against its other price.
      const endOwnTrial = async (): Promise<void> => {
        if (
          trialMade &&
          subscription.replayed !== true &&
          subscription.status === 'trialing' &&
          config.stripe.subscriptions.cancelTrial !== undefined
        ) {
          try {
            await config.stripe.subscriptions.cancelTrial(subscription.id);
            if (config.trials !== undefined)
              await groupTrial(config.trials, uid, priceId, mates).release(claimId);
          } catch (error) {
            unpaidEndFailed(error);
          }
        }
      };
      // Two overlapping calls can each make a subscription for the price: with automatic tax the key follows the address, so a changed address gives
      // another key, and a call refused the trial makes one without it beside the trial one. A call that sees the other's ends the one it made, so that
      // two are never payable and the next try is not blocked.
      if (
        !reused &&
        subscription.replayed !== true &&
        (subscription.status === 'incomplete' || trialMade)
      ) {
        for (const twin of after.subscriptions) {
          if (twin.id === subscription.id) continue;
          if (twin.status !== 'incomplete' && twin.status !== 'trialing') continue;
          const read = await config.stripe.subscriptions.retrieve(twin.id);
          if (read === null || !isOwn(read)) continue;
          await endOwn();
          await endOwnTrial();
          // A trialing one with no setup left to do is one the user holds.
          return refuse(
            twin.status === 'trialing' && secretOf(read)?.type !== 'setup'
              ? 'already_subscribed'
              : 'payment_pending',
          );
        }
      }
      const madeMeanwhile = await mateRefusal(subscription.id);
      if (madeMeanwhile !== undefined) {
        // Two sheets opened at once for two prices of one group each made a subscription and see the other's, whether that one is waiting for a payment
        // or already trialing. The call ends the one it made and handed out to nobody, so the next try is not blocked for hours.
        await endOwn();
        await endOwnTrial();
        return refuse(madeMeanwhile);
      }

      const key = await config.stripe.ephemeralKeys.create(
        { customer: customerId },
        { apiVersion: STRIPE_API_VERSION },
      );
      const keyLive: unknown = key.livemode;
      const keyRefused = answerRefusal(keyLive, stripeMode);
      if (keyRefused !== undefined) return refuse(keyRefused);
      const keySecret: unknown = key.secret;
      if (typeof keySecret !== 'string' || keySecret === '') return refuse('upstream_error');

      if (await isErased(config.erased, uid)) return refuse('user_erased'); // erased while this call ran: hand out nothing
      say({ code: reused ? 'subscription_sheet_reused' : 'subscription_sheet_created' });
      return {
        ok: true,
        clientSecret: found.secret,
        intentType: found.type,
        ephemeralKeySecret: keySecret,
        customerId,
      };
    } catch (error) {
      if (claimed && config.trials !== undefined && (!createSent || madeNothing(error))) {
        await groupTrial(config.trials, uid, priceId, groupmates(config.priceGroups, priceId))
          .release(claimId)
          .catch(() => undefined);
      }
      if (config.automaticTax === true && isTaxLocationFault(error))
        return refuse('tax_location_invalid', error);
      return refuse(isRejectedByStripe(error) ? 'upstream_rejected' : 'upstream_error', error);
    }
  };
}
