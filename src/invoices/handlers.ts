import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { InvoiceState, InvoiceStore, InvoiceStripeClient } from './types.js';

export interface InvoiceHandlersInput {
  readonly stripe: InvoiceStripeClient;
  readonly invoices: InvoiceStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
}

const INVOICE_ID = /^in_[A-Za-z0-9_]{1,200}$/;
const USER_ID = /^[A-Za-z0-9_.:@-]{1,128}$/;

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

/**
 * The handlers for invoices, to be passed as `handlers` to the webhook handler: `invoice.paid`, `invoice.payment_failed`, `invoice.finalized`, `invoice.finalized` and `invoice.payment_action_required`.
 *
 * An event only says which invoice changed. The handler fetches the invoice from Stripe again and writes what Stripe says now, never
 * what the event body says. The user id comes from the subscription metadata snapshot on the invoice. An invoice with no user id, an
 * object that is not test mode and one that is not the invoice the event named are skipped with a code and nothing is written.
 * The invoice link, email and address are never read into the document. The subscription id is stored as a reference only.
 *
 * `invoice.payment_action_required` sets `paymentActionRequired` to true on the invoice document; every other invoice event sets it to false,
 * so the flag always follows the last write.
 *
 * A subscription part that also handles these two event types should be joined with these handlers through `composeHandlers`.
 */
export function createInvoiceHandlers(input: InvoiceHandlersInput): Record<string, EventHandler> {
  if (
    typeof (input.stripe as Partial<InvoiceStripeClient> | undefined)?.invoices?.retrieve !==
    'function'
  ) {
    throw new TypeError('stripe must provide invoices.retrieve');
  }
  if (typeof (input.invoices as Partial<InvoiceStore> | undefined)?.apply !== 'function') {
    throw new TypeError('invoices must provide apply');
  }
  const now = input.now ?? Date.now;

  const forEvent =
    (paymentActionRequired: boolean): EventHandler =>
    async (event) => {
      const id = objectId(event);
      if (typeof id !== 'string' || !INVOICE_ID.test(id)) return { skipped: 'no_invoice_id' };
      const observedAt = now(); // taken before the fetch: a later fetch always carries a later time
      const invoice = await input.stripe.invoices.retrieve(id);
      if (invoice.livemode) return { skipped: 'live_object' };
      if (invoice.id !== id) return { skipped: 'object_mismatch' };
      const uid = (
        invoice.subscription_metadata as Partial<Record<string, string>> | null | undefined
      )?.['firebaseUid'];
      if (typeof uid !== 'string' || !USER_ID.test(uid)) return { skipped: 'no_user_id' };
      const state: InvoiceState = {
        status: invoice.status ?? 'draft',
        amountDue: invoice.amount_due,
        amountPaid: invoice.amount_paid,
        currency: invoice.currency,
        firebaseUid: uid,
        ...(typeof invoice.customer === 'string' ? { customerId: invoice.customer } : {}),
        ...(typeof invoice.subscription === 'string'
          ? { subscriptionId: invoice.subscription }
          : {}),
        paymentActionRequired,
        created: invoice.created,
        observedAt,
      };
      await input.invoices.apply(id, state);
      return undefined;
    };
  const handler = forEvent(false);
  const handlers: Record<string, EventHandler> = {
    'invoice.paid': handler,
    'invoice.payment_failed': handler,
    'invoice.finalized': handler,
    'invoice.payment_action_required': forEvent(true),
  };
  return handlers;
}
