/**
 * The subscription an invoice object names, as the raw value (a subscription id or an object with an `id`), or undefined. The current API puts it
 * under `parent.subscription_details.subscription`; an older-shaped invoice has it at the top level as `subscription`, which is the fallback.
 * This is the one place that knows both shapes: the subscription sync and the invoice handlers both use it.
 */
export function subscriptionRefOfInvoice(object: Record<string, unknown>): unknown {
  const parent = object['parent'];
  const details =
    typeof parent === 'object' && parent !== null
      ? (parent as { subscription_details?: unknown }).subscription_details
      : undefined;
  const nested =
    typeof details === 'object' && details !== null
      ? (details as { subscription?: unknown }).subscription
      : undefined;
  return nested ?? object['subscription'];
}
