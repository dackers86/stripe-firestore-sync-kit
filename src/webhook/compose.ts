import type { EventHandler } from './handler.js';
import { agreedMode, withModeOnHandlers } from '../mode.js';
import { isEventWait } from './wait.js';

/**
 * The webhook handler takes one handler per event type. Several parts of a kit can need the same type (for example both one-off payments
 * and subscriptions need `checkout.session.completed`), so this joins their registries into one.
 *
 * For a type that more than one registry has, the handlers run one after another in the order the registries were given. The event is
 * still recorded once, by the webhook handler. A handler that skips does not stop the others; if every handler skipped, the event is
 * skipped with the first code, otherwise it counts as applied. No skip is lost: the further codes, or every code when the event counts as applied,
 * are answered as `alsoSkipped`, and the webhook handler and the queue worker log each as `handler_skipped`. If a handler fails, the others still run, then one error is thrown (the first that is not a wait, else the first wait, so a real fault is never hidden by a handler that only has to wait),
 * so nothing is recorded, the response is 500 and Stripe delivers the event again. Handlers must therefore be safe to run again.
 * Registries made for different modes (live and test) cannot be joined: a `TypeError` is thrown.
 */
export function composeHandlers(
  ...registries: readonly Readonly<Record<string, EventHandler>>[]
): Record<string, EventHandler> {
  // throws when the registries were made for different modes
  agreedMode(registries.flatMap((registry) => Object.values(registry)));
  const byType = new Map<string, EventHandler[]>();
  for (const registry of registries) {
    for (const [type, handler] of Object.entries(registry)) {
      byType.set(type, [...(byType.get(type) ?? []), handler]);
    }
  }
  const merged: Record<string, EventHandler> = {};
  for (const [type, list] of byType) {
    const [only] = list;
    if (list.length === 1 && only !== undefined) {
      merged[type] = only;
      continue;
    }
    merged[type] = async (event) => {
      let failure: { readonly error: unknown } | undefined;
      let applied = false;
      const skips: string[] = [];
      for (const handler of list) {
        try {
          const result = await handler(event);
          if (result === undefined || typeof result !== 'object') applied = true;
          else {
            // a composition inside this one may have done its work and still carry codes
            if (result.skipped === undefined) applied = true;
            else skips.push(result.skipped);
            skips.push(...(result.alsoSkipped ?? []));
          }
        } catch (error) {
          // a real failure is thrown in preference to a wait, so that it is counted and logged as one
          if (failure === undefined || (isEventWait(failure.error) && !isEventWait(error))) {
            failure = { error };
          }
        }
      }
      if (failure !== undefined) throw failure.error;
      const [first, ...rest] = skips;
      if (first === undefined) return undefined;
      if (applied) return { alsoSkipped: skips };
      return rest.length === 0 ? { skipped: first } : { skipped: first, alsoSkipped: rest };
    };
    const own = agreedMode(list);
    if (own !== undefined) withModeOnHandlers(own, { [type]: merged[type] });
  }
  return merged;
}
