import type { EventHandler } from './handler.js';

/**
 * The webhook handler takes one handler per event type. Several parts of a kit can need the same type (for example both one-off payments
 * and subscriptions need `checkout.session.completed`), so this joins their registries into one.
 *
 * For a type that more than one registry has, the handlers run one after another in the order the registries were given. The event is
 * still recorded once, by the webhook handler. A handler that skips does not stop the others; if every handler skipped, the event is
 * skipped with the first code, otherwise it counts as applied. If a handler fails, the others still run, then the first error is thrown,
 * so nothing is recorded, the response is 500 and Stripe delivers the event again. Handlers must therefore be safe to run again.
 */
export function composeHandlers(
  ...registries: readonly Readonly<Record<string, EventHandler>>[]
): Record<string, EventHandler> {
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
      let firstSkip: string | undefined;
      for (const handler of list) {
        try {
          const result = await handler(event);
          if (result === undefined || typeof result !== 'object') applied = true;
          else firstSkip ??= result.skipped;
        } catch (error) {
          failure ??= { error };
        }
      }
      if (failure !== undefined) throw failure.error;
      if (!applied && firstSkip !== undefined) return { skipped: firstSkip };
      return undefined;
    };
  }
  return merged;
}
