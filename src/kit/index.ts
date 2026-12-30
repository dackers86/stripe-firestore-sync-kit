// The entry of the function kit: the functions an installed kit deploys. Nothing is read and no app is started while it loads.
import { getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { error, info, warn } from 'firebase-functions/logger';
import { onCall, onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import {
  createPaymentStripeClient,
  createPortalStripeClient,
  createSessionStripeClient,
  createStripeClient,
  createStripeEventsApi,
  createStripeSubscriptionSource,
} from '@dacks_developer/stripe-firestore-sync-kit/lib';
import { runBackfill } from './backfill.js';
import { answerCheckout } from './checkout.js';
import { answerConfirm } from './confirm.js';
import { answerPortal } from './portal.js';
import {
  callableMaxInstances,
  erasedMarkKey,
  stripeApiKey,
  stripeWebhookSecret,
} from './params.js';
import {
  backfillEnabled,
  confirmCheckoutEnabled,
  unknownSwitchValues,
  webhookInstanceCap,
} from './settings.js';
import { severityOf } from './severity.js';
import { answerWebhook } from './webhook.js';

/** The name firebase-admin gives the app that `initializeApp()` starts without a name. */
const DEFAULT_APP = '[DEFAULT]';

/**
 * Firestore on the default app, started on first use. Other apps can exist before it: firebase-functions starts an app of its own to check the ID
 * token of a signed-in caller, so the default app is looked for by name rather than assumed from any app being there.
 */
function database() {
  if (!getApps().some((app) => app.name === DEFAULT_APP)) initializeApp();
  return getFirestore();
}

/** Writes an entry at the severity of its code: failures as errors, refusals as warnings, the rest as info. */
function write(entry: {
  readonly code?: unknown;
  readonly failed?: unknown;
  readonly setting?: unknown;
}): void {
  const severity = severityOf(entry);
  if (severity === 'error') error(entry);
  else if (severity === 'warn') warn(entry);
  else info(entry);
}

// A wrong value of a switch is read as off or unset and never stops a deploy, so each one is named here, at load, without its value.
for (const setting of unknownSwitchValues(process.env))
  write({ code: 'unknown_setting_value', setting });

/** The time limit of the webhook function, in seconds. Each Stripe call in a handler is limited to 10 seconds a try, so one call and its retries end inside it. */
const WEBHOOK_TIMEOUT_SECONDS = 60;

/**
 * The optional cap on the webhook's instances. The deploy reads the variable from the instance's `.env` file while it loads this entry (the file
 * is part of the environment of that step), so the value is read here and not from a parameter: a parameter has no value that leaves a limit out.
 */
const webhookMaxInstances = webhookInstanceCap(process.env['WEBHOOK_MAX_INSTANCES']);

export const stripeWebhook = onRequest(
  {
    secrets: [stripeApiKey, stripeWebhookSecret, erasedMarkKey],
    timeoutSeconds: WEBHOOK_TIMEOUT_SECONDS,
    ...(webhookMaxInstances === undefined ? {} : { maxInstances: webhookMaxInstances }),
  },
  (request, response) =>
    answerWebhook(request, response, {
      database,
      log: write,
    }),
);

/** The time limit of the scheduled backfill, in seconds: the most a scheduled function may run. */
const BACKFILL_TIMEOUT_SECONDS = 540;

/** The time limit of the callables, in seconds. Each Stripe try is limited to 10 seconds; the platform default is not left to chance. */
const CALLABLE_TIMEOUT_SECONDS = 60;

export const createCheckoutSession = onCall(
  {
    secrets: [stripeApiKey],
    maxInstances: callableMaxInstances,
    timeoutSeconds: CALLABLE_TIMEOUT_SECONDS,
  },
  (request) =>
    answerCheckout(request, {
      database,
      checkout: createStripeClient,
      log: write,
    }),
);

export const createPortalSession = onCall(
  {
    secrets: [stripeApiKey],
    maxInstances: callableMaxInstances,
    timeoutSeconds: CALLABLE_TIMEOUT_SECONDS,
  },
  (request) =>
    answerPortal(request, {
      database,
      portal: createPortalStripeClient,
      log: write,
    }),
);

/**
 * The optional confirm function, which a success page calls to store the subscription of its session at once. It is off unless
 * `ENABLE_CONFIRM_CHECKOUT` is `on` in the instance's `.env` file when the deploy loads this entry. Off, this export is empty and the deploy
 * creates no function for it. Like the webhook cap, the value is read from the environment here, because a parameter cannot leave a function out.
 */
export const confirmCheckoutSession = confirmCheckoutEnabled(process.env['ENABLE_CONFIRM_CHECKOUT'])
  ? onCall(
      {
        secrets: [stripeApiKey, erasedMarkKey],
        maxInstances: callableMaxInstances,
        timeoutSeconds: CALLABLE_TIMEOUT_SECONDS,
      },
      (request) =>
        answerConfirm(request, {
          database,
          sessions: createSessionStripeClient,
          payments: createPaymentStripeClient,
          subscriptions: createStripeSubscriptionSource,
          log: write,
        }),
    )
  : undefined;

/**
 * The optional scheduled backfill, which recovers the events that Stripe still lists as undelivered. It is off unless `ENABLE_SCHEDULED_BACKFILL`
 * is `on` in the instance's `.env` file when the deploy loads this entry. Off, this export is empty: the deploy creates no function and no
 * Cloud Scheduler job for it. On, it runs every six hours, on one instance, with the webhook's three secrets.
 */
export const recoverMissedEvents = backfillEnabled(process.env['ENABLE_SCHEDULED_BACKFILL'])
  ? onSchedule(
      {
        schedule: 'every 6 hours',
        secrets: [stripeApiKey, stripeWebhookSecret, erasedMarkKey],
        timeoutSeconds: BACKFILL_TIMEOUT_SECONDS,
        maxInstances: 1,
      },
      () => runBackfill({ database, events: createStripeEventsApi, log: write }),
    )
  : undefined;
