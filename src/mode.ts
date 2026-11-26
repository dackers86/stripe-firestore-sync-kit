/**
 * The one rule for live and test mode: an event or a Stripe object is used only when its `livemode` matches the mode of the key. The mode
 * comes from the client (`client.mode`, set from the key); the kit's handlers carry it, so the webhook handler, the worker and a composition
 * learn it from the same key and refuse to be joined with another. A client or handler that names no mode counts as a test one; see `clientMode`.
 */
import type { StripeKeyMode } from './api-key.js';

/** Why an object is not used: a live object under a test key, or any other value that is not the key's mode. */
export type ModeRefusal = 'live_object' | 'mode_mismatch';

/** True only when `livemode` is exactly the boolean of the mode. A missing or malformed value matches neither. */
export function isModeObject(livemode: unknown, mode: StripeKeyMode): boolean {
  return livemode === (mode === 'live');
}

/** The code a handler skips with, or undefined when the object may be used. */
export function modeRefusal(livemode: unknown, mode: StripeKeyMode): ModeRefusal | undefined {
  if (isModeObject(livemode, mode)) return undefined;
  return mode === 'test' && livemode === true ? 'live_object' : 'mode_mismatch';
}

/** The code a function refuses an answer of Stripe with, or undefined when it may be used. */
export function answerRefusal(
  livemode: unknown,
  mode: StripeKeyMode,
): 'live_mode_refused' | 'mode_mismatch' | undefined {
  if (isModeObject(livemode, mode)) return undefined;
  return mode === 'test' ? 'live_mode_refused' : 'mode_mismatch';
}

function checked(mode: unknown): StripeKeyMode {
  if (mode !== 'live' && mode !== 'test') throw new TypeError('mode must be live or test');
  return mode;
}

/**
 * The mode of a Stripe client. A client that names none counts as test: it refuses live objects, and it accepts test objects even when its key is
 * live, so a caller-built client must carry its mode (see the installation guide).
 */
export function clientMode(client: unknown): StripeKeyMode {
  const mode = (client as { readonly mode?: unknown } | null | undefined)?.mode;
  return mode === undefined ? 'test' : checked(mode);
}

/** Records on each handler the mode it was made for. A handler cannot be given a second mode. */
export function withModeOnHandlers<Registry extends object>(
  mode: StripeKeyMode,
  handlers: Registry,
): Registry {
  for (const handler of Object.values(handlers) as object[]) {
    Object.defineProperty(handler, 'stripeMode', { value: mode });
  }
  return handlers;
}

/** The mode the handlers and a declared mode agree on, or undefined when neither names one. Throws when two differ. */
export function agreedMode(handlers: object, declared?: unknown): StripeKeyMode | undefined {
  const named = new Set<StripeKeyMode>(declared === undefined ? [] : [checked(declared)]);
  for (const handler of Object.values(handlers)) {
    const mode = (handler as { readonly stripeMode?: StripeKeyMode }).stripeMode;
    if (mode !== undefined) named.add(mode);
  }
  if (named.size > 1) {
    throw new TypeError('the handlers and the mode name both live and test mode; use one key');
  }
  return [...named][0];
}
