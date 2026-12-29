import { verifySignature, type VerifyResult } from './signature.js';
import { STRIPE_API_VERSION } from '../checkout/stripe-client.js';
import type { EventRecord, EventStore } from './store.js';
import { errorClassOf, errorCodeEntry } from './gone.js';
import { agreedMode, isModeObject } from '../mode.js';
import type { StripeKeyMode } from '../api-key.js';

/** The part of a verified Stripe event that handlers receive. Only events in the mode of the wiring ever reach a handler. */
export interface WebhookEvent {
  readonly id: string;
  readonly type: string;
  readonly livemode: boolean;
  readonly data: unknown;
}

/**
 * What a handler may answer: nothing (the work was done), or `{ skipped: code }` when it deliberately did nothing, for example because
 * the event carries no user id. The event is then recorded as skipped, with the code on the record and in the log.
 */
export interface HandlerSkip {
  readonly skipped: string;
  /** Codes of further handlers of the same event that also skipped (see `composeHandlers`). Each is logged as `handler_skipped`. */
  readonly alsoSkipped?: readonly string[];
}

/**
 * What a composed handler answers when the work of one handler was done and another skipped: the event is recorded as applied, and each code is
 * logged as `handler_skipped`.
 */
export interface HandlerPartialSkip {
  readonly skipped?: undefined;
  readonly alsoSkipped: readonly string[];
}

/** What a handler may answer: nothing when the work was done, a skip, or (from a composition) work done with further skips. */
// A handler that has nothing to report answers void, so the union keeps void on purpose.
// eslint-disable-next-line @typescript-eslint/no-invalid-void-type
export type HandlerResult = void | HandlerSkip | HandlerPartialSkip;

export type EventHandler = (event: WebhookEvent) => Promise<HandlerResult>;

/** A log line: a fixed code and, once the body was verified and checked, the event id and type. Nothing else, ever. */
export interface LogEntry {
  readonly code: string;
  readonly eventId?: string;
  readonly type?: string;
  /** For a skipped event: why the handler skipped it, as a fixed lower case code. */
  readonly reason?: string;
  /** For `processing_failed`: the class name of the error (for example `StripeAPIError`), never its message or any id. */
  readonly errorClass?: string;
  /** For `processing_failed`: the error's code when it is a short plain token or number (for example `resource_missing` or `10`), never a message or id. */
  readonly errorCode?: string;
  /** For `api_version_mismatch`: the version the event carries, when it has the shape of a Stripe version. */
  readonly apiVersion?: string;
  /** For `api_version_mismatch`: the version the kit expects. */
  readonly expectedApiVersion?: string;
}

export interface WebhookConfigInput {
  /**
   * The endpoint signing secret (`whsec_...`), or a list of up to five while one endpoint is replaced by another: a request signed with any
   * secret of the list is accepted. Supplied from a secret parameter at run time, never written to a file or a log.
   */
  readonly endpointSecret: string | readonly string[];
  readonly store: EventStore;
  /** Seconds between the signing time and now that are still accepted. 1 to 3600, default 300. Zero is refused. */
  readonly toleranceSeconds?: number;
  /** Days an event record is kept before its `expiresAt` allows deletion. 1 to 365, default 30. */
  readonly ttlDays?: number;
  /**
   * The Stripe API version the kit expects events in, which is the version its Stripe client pins (default `STRIPE_API_VERSION`). An event
   * that carries another `api_version` is still processed (handlers read the object from Stripe at the pinned version) and the mismatch is logged.
   */
  readonly apiVersion?: string;
  /** Largest accepted request body in bytes, checked before any signature work. Default 1 MiB. */
  readonly maxBodyBytes?: number;
  /** Work to do per event type. A type without a handler is recorded as skipped. */
  readonly handlers?: Readonly<Record<string, EventHandler>>;
  /**
   * The mode of the events to accept. The kit's handlers carry the mode of their client's key, so this is needed only for handlers of the
   * app (`stripeKeyMode(key)`). A mode that differs from the handlers' throws. Without either, test mode.
   */
  readonly mode?: StripeKeyMode;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  readonly log?: (entry: LogEntry) => void;
}

export interface WebhookConfig extends Omit<WebhookConfigInput, 'endpointSecret'> {
  /** Every accepted signing secret, checked. */
  readonly endpointSecret: readonly string[];
  readonly toleranceSeconds: number;
  readonly ttlDays: number;
  readonly maxBodyBytes: number;
  readonly apiVersion: string;
  readonly mode: StripeKeyMode;
}

export interface WebhookRequest {
  readonly method: string;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  /** The request body exactly as received. Not parsed, not re-serialised, not decoded by a framework. */
  readonly rawBody: string | Uint8Array;
}

export interface WebhookResponse {
  readonly status: number;
  readonly body: Readonly<Record<string, string | boolean>>;
}

/** The most signing secrets one endpoint accepts: two cover a replacement, a few more leave room for a slow one. */
const MAX_SECRETS = 5;
const SECRET_SHAPE = /^whsec_[A-Za-z0-9_+/=-]{8,200}$/;
const EVENT_ID = /^evt_[A-Za-z0-9_]{1,200}$/;
const EVENT_TYPE = /^[a-z0-9_.]{1,100}$/;
const SKIP_CODE = /^[a-z_]{1,40}$/;

/** A handler's answer as the record and the log use it: the skip code of a skipped event, and the further codes to log. Only plain codes pass. */
export function readHandlerResult(result: HandlerResult): {
  readonly skip: string | undefined;
  readonly also: readonly string[];
} {
  if (typeof result !== 'object') return { skip: undefined, also: [] };
  const plain = (code: string): string => (SKIP_CODE.test(code) ? code : 'invalid_reason');
  const also = (result.alsoSkipped ?? []).map(plain);
  // An answer with no skip code is work that was done, with the further codes of a composition.
  if (result.skipped !== undefined) return { skip: plain(result.skipped), also };
  return { skip: undefined, also };
}
const API_VERSION = /^\d{4}-\d{2}-\d{2}(\.[a-z0-9_]{1,40})?$/;
const DAY_MS = 86_400_000;

function integerInRange(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const chosen = value ?? fallback;
  if (!Number.isInteger(chosen) || chosen < min || chosen > max) {
    throw new RangeError(`${name} must be a whole number from ${String(min)} to ${String(max)}`);
  }
  return chosen;
}

/** The settings the inline and the queued handler share: the secret, the limits and the expected API version, checked and defaulted. */
export function defineDeliveryConfig(input: {
  readonly endpointSecret: string | readonly string[];
  readonly toleranceSeconds?: number | undefined;
  readonly ttlDays?: number | undefined;
  readonly maxBodyBytes?: number | undefined;
  readonly apiVersion?: string | undefined;
  readonly mode?: StripeKeyMode | undefined;
}): DeliveryConfig & { readonly ttlDays: number } {
  const secrets: readonly unknown[] = Array.isArray(input.endpointSecret)
    ? (input.endpointSecret as readonly unknown[])
    : [input.endpointSecret];
  if (
    secrets.length < 1 ||
    secrets.length > MAX_SECRETS ||
    !secrets.every((secret) => typeof secret === 'string' && SECRET_SHAPE.test(secret))
  ) {
    throw new TypeError('endpointSecret is not a webhook signing secret');
  }
  const apiVersion = input.apiVersion ?? STRIPE_API_VERSION;
  if (typeof apiVersion !== 'string' || !API_VERSION.test(apiVersion)) {
    throw new TypeError('apiVersion is not a Stripe API version');
  }
  return {
    endpointSecret: secrets as readonly string[],
    apiVersion,
    mode: agreedMode({}, input.mode) ?? 'test',
    toleranceSeconds: integerInRange(input.toleranceSeconds, 300, 1, 3600, 'toleranceSeconds'),
    ttlDays: integerInRange(input.ttlDays, 30, 1, 365, 'ttlDays'),
    maxBodyBytes: integerInRange(input.maxBodyBytes, 1_048_576, 1, 16_777_216, 'maxBodyBytes'),
  };
}

/** Checks the config and fills in the defaults. Error messages never contain the secret. */
export function defineWebhookConfig(input: WebhookConfigInput): WebhookConfig {
  const mode = agreedMode(input.handlers ?? {}, input.mode);
  const delivery = defineDeliveryConfig({ ...input, mode });
  if (typeof (input.store as Partial<EventStore> | undefined)?.runOnce !== 'function') {
    throw new TypeError('store must provide runOnce');
  }
  return { ...input, ...delivery };
}

function reply(status: number, body: WebhookResponse['body']): WebhookResponse {
  return { status, body };
}

function signatureHeader(headers: WebhookRequest['headers']): string | undefined | null {
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== 'stripe-signature') continue;
    if (typeof value === 'string' || value === undefined) return value;
    return value.length === 1 ? value[0] : null; // more than one header value is not something Stripe sends
  }
  return undefined;
}

export type ParsedEvent =
  | { readonly kind: 'event'; readonly event: WebhookEvent; readonly apiVersion?: unknown }
  | {
      readonly kind: 'invalid_body' | 'invalid_event' | 'live_event_refused' | 'test_event_refused';
      readonly eventId?: string;
      readonly type?: string;
    };

function parseEvent(rawBody: string | Uint8Array, mode: StripeKeyMode): ParsedEvent {
  let text: string;
  try {
    text =
      typeof rawBody === 'string'
        ? rawBody
        : new TextDecoder('utf-8', { fatal: true }).decode(rawBody);
  } catch {
    return { kind: 'invalid_body' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { kind: 'invalid_body' };
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
    return { kind: 'invalid_body' };
  const fields = parsed as Record<string, unknown>;
  const result = parseEventFields(fields, mode);
  const carried = fields['api_version'];
  return result.kind === 'event' && carried !== undefined && carried !== null
    ? { ...result, apiVersion: carried }
    : result;
}

/** Checks the fields of an event object that has already been read (from a signed request, or from the Events API): id, type and mode. */
export function parseEventFields(
  fields: Record<string, unknown>,
  mode: StripeKeyMode = 'test',
): ParsedEvent {
  const id = fields['id'];
  const type = fields['type'];
  const livemode = fields['livemode'];
  if (typeof id !== 'string' || !EVENT_ID.test(id)) return { kind: 'invalid_event' };
  if (typeof type !== 'string' || !EVENT_TYPE.test(type)) return { kind: 'invalid_event' };
  if (typeof livemode !== 'boolean') return { kind: 'invalid_event' };
  if (!isModeObject(livemode, mode)) {
    const kind = livemode ? 'live_event_refused' : 'test_event_refused';
    return { kind, eventId: id, type };
  }
  return { kind: 'event', event: { id, type, livemode, data: fields['data'] } };
}

/** What processing one event came to: it was recorded now with this outcome, or it had been recorded before. */
export type ProcessResult =
  | {
      readonly status: 'recorded';
      readonly outcome: EventRecord['outcome'];
      readonly reason?: string;
    }
  | { readonly status: 'duplicate' };

/**
 * Runs the handler for one event and records it, once: the same step the webhook handler takes after it has verified a delivery, and the one a
 * replay of a missed event takes. It does not verify anything: the caller must hold an event that came from Stripe. Rejects, recording nothing, when
 * the work or the store fails. Logs carry fixed codes and the Stripe event id and type, never a key, a secret or personal data; see the operations page for the list.
 */
export function createEventProcessor(
  input: WebhookConfigInput,
): (event: WebhookEvent, receivedMs?: number) => Promise<ProcessResult> {
  const config = defineWebhookConfig(input);
  return makeProcessor(config);
}

function makeProcessor(
  config: WebhookConfig,
): (event: WebhookEvent, receivedMs?: number) => Promise<ProcessResult> {
  const now = config.now ?? Date.now;
  const log = config.log ?? (() => undefined);
  return async (event, receivedMs = now()) => {
    if (!isModeObject(event.livemode, config.mode)) {
      log({ code: 'mode_mismatch', eventId: event.id, type: event.type });
      throw new Error('mode_mismatch'); // nothing runs and nothing is recorded
    }
    const handler = config.handlers?.[event.type];
    const record: { -readonly [K in keyof EventRecord]: EventRecord[K] } = {
      id: event.id,
      type: event.type,
      receivedAt: new Date(receivedMs).toISOString(),
      expiresAt: new Date(receivedMs + config.ttlDays * DAY_MS).toISOString(),
      outcome: handler === undefined ? 'skipped' : 'applied',
    };
    let skipReason: string | undefined;
    let alsoSkipped: readonly string[] = [];
    try {
      const first = await config.store.runOnce(record, async () => {
        // A store may run this work again (a Firestore transaction does when the data changed): what an earlier run set must not outlive it.
        record.outcome = handler === undefined ? 'skipped' : 'applied';
        delete record.skipCode;
        skipReason = undefined;
        alsoSkipped = [];
        const result = handler === undefined ? undefined : await handler(event);
        const read = readHandlerResult(result);
        alsoSkipped = read.also;
        if (read.skip !== undefined) {
          record.outcome = 'skipped'; // set before the store writes the record, which happens after this work
          skipReason = read.skip;
          record.skipCode = skipReason; // kept on the record so it can be read later, not only in the log
        }
      });
      if (!first) {
        log({ code: 'duplicate', eventId: event.id, type: event.type });
        return { status: 'duplicate' };
      }
    } catch (error) {
      log({
        code: 'processing_failed',
        errorClass: errorClassOf(error),
        ...errorCodeEntry(error),
        eventId: event.id,
        type: event.type,
      });
      // eslint-disable-next-line preserve-caught-error -- the cause is left off on purpose: its message may carry ids
      throw new Error('processing_failed'); // nothing was recorded: Stripe's retry (or the next replay) runs the work again
    }
    for (const reason of alsoSkipped) {
      log({ code: 'handler_skipped', reason, eventId: event.id, type: event.type });
    }
    log({
      code: record.outcome,
      ...(skipReason === undefined ? {} : { reason: skipReason }),
      eventId: event.id,
      type: event.type,
    });
    return {
      status: 'recorded',
      outcome: record.outcome,
      ...(skipReason === undefined ? {} : { reason: skipReason }),
    };
  };
}

/** What `verifyDelivery` needs from a config. */
export interface DeliveryConfig {
  /** Every accepted signing secret, checked and in the order given. */
  readonly endpointSecret: readonly string[];
  readonly toleranceSeconds: number;
  readonly maxBodyBytes: number;
  readonly apiVersion: string;
  readonly mode: StripeKeyMode;
}

export type VerifiedDelivery =
  | { readonly ok: true; readonly event: WebhookEvent; readonly receivedMs: number }
  | { readonly ok: false; readonly response: WebhookResponse };

/**
 * Verifies the signature against each secret of the list and accepts the request when one matches. Every secret is tried, so the time taken
 * does not say which one matched. When none accepts, the answer is the most telling refusal: a signature that matched but is too old
 * (`stale`) is reported ahead of `no_match`.
 */
function verifyWithAny(
  config: DeliveryConfig,
  rawBody: string | Uint8Array,
  header: string | undefined,
  receivedMs: number,
): VerifyResult {
  const verdicts = config.endpointSecret.map((secret) =>
    verifySignature({
      rawBody,
      header,
      secret,
      nowSeconds: Math.floor(receivedMs / 1000),
      toleranceSeconds: config.toleranceSeconds,
    }),
  );
  return (
    verdicts.find((verdict) => verdict.ok) ??
    verdicts.find((verdict) => !verdict.ok && verdict.reason !== 'no_match') ??
    verdicts[0] ?? { ok: false, reason: 'no_match' }
  );
}

/**
 * The checks every delivery passes before anything is recorded: method, size, signature on the raw body, age, event shape and mode, in that order.
 * Every refusal is a fixed code with its answer; nothing from the request is ever echoed or logged. An event in another API version than the
 * expected one is logged and still accepted.
 */
export function verifyDelivery(
  config: DeliveryConfig,
  request: WebhookRequest,
  now: () => number,
  log: (entry: LogEntry) => void,
): VerifiedDelivery {
  const refuse = (status: number, code: string): VerifiedDelivery => ({
    ok: false,
    response: reply(status, { error: code }),
  });
  if (request.method.toUpperCase() !== 'POST') {
    log({ code: 'method_not_allowed' });
    return refuse(405, 'method_not_allowed');
  }
  const size =
    typeof request.rawBody === 'string'
      ? Buffer.byteLength(request.rawBody, 'utf8')
      : request.rawBody.byteLength;
  if (size > config.maxBodyBytes) {
    log({ code: 'body_too_large' });
    return refuse(413, 'body_too_large');
  }

  const header = signatureHeader(request.headers);
  if (header === null) {
    log({ code: 'malformed_header' });
    return refuse(400, 'malformed_header');
  }
  const receivedMs = now();
  const verdict = verifyWithAny(config, request.rawBody, header, receivedMs);
  if (!verdict.ok) {
    log({ code: verdict.reason });
    return refuse(400, verdict.reason);
  }

  const parsed = parseEvent(request.rawBody, config.mode);
  if (parsed.kind !== 'event') {
    log({
      code: parsed.kind,
      ...(parsed.eventId === undefined ? {} : { eventId: parsed.eventId }),
      ...(parsed.type === undefined ? {} : { type: parsed.type }),
    });
    return refuse(400, parsed.kind);
  }

  const { event } = parsed;
  if (parsed.apiVersion !== undefined && parsed.apiVersion !== config.apiVersion) {
    log({
      code: 'api_version_mismatch',
      eventId: event.id,
      type: event.type,
      ...(typeof parsed.apiVersion === 'string' && API_VERSION.test(parsed.apiVersion)
        ? { apiVersion: parsed.apiVersion }
        : {}),
      expectedApiVersion: config.apiVersion,
    });
  }
  return { ok: true, event, receivedMs };
}

/**
 * Builds the request handler. The order is fixed: method, size, signature on the raw body, age, event shape, mode, then the
 * one record per event, written with the work. Every refusal is a fixed code; nothing from the request is ever echoed or logged.
 */
export function createWebhookHandler(
  input: WebhookConfigInput,
): (request: WebhookRequest) => Promise<WebhookResponse> {
  const config = defineWebhookConfig(input);
  const now = config.now ?? Date.now;
  const log = config.log ?? (() => undefined);
  const processEvent = makeProcessor(config);

  return async (request) => {
    const delivery = verifyDelivery(config, request, now, log);
    if (!delivery.ok) return delivery.response;
    try {
      const result = await processEvent(delivery.event, delivery.receivedMs);
      return result.status === 'duplicate'
        ? reply(200, { received: true, duplicate: true })
        : reply(200, { received: true, outcome: result.outcome });
    } catch {
      return reply(500, { error: 'processing_failed' }); // nothing was recorded: Stripe's retry runs the work again
    }
  };
}
