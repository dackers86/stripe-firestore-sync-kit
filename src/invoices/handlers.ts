import { ownCustomerCheck, type CustomerMapping } from '../customers/own-customer.js';
import type { CustomerMetadata } from '../customers/extra-metadata.js';
import type { EventHandler, WebhookEvent } from '../webhook/handler.js';
import type { InvoiceObject, InvoiceState, InvoiceStore, InvoiceStripeClient } from './types.js';
import { isUserId } from '../user-id.js';
import type { ErasedUserStore } from '../erasure/erased-types.js';
import { assertErasedChoice, isErased } from '../erasure/is-erased.js';
import { subscriptionRefOfInvoice } from './subscription-ref.js';
import { errorCodeOf, orGone } from '../webhook/gone.js';
import { clientMode, modeRefusal, withModeOnHandlers } from '../mode.js';
import { retryOnConflict } from '../retry-on-conflict.js';

export interface InvoiceHandlersInput {
  readonly stripe: InvoiceStripeClient;
  readonly invoices: InvoiceStore;
  /** The clock, in milliseconds since the epoch. Tests replace it. */
  readonly now?: () => number;
  /**
   * Required. The store that erasure writes to (see `createUserErasure`): an event for a user it names is skipped as `user_erased` and writes nothing, so a late
   * event cannot bring back the records of an erased user. Pass `false` only if no user is ever erased: events then write those records again.
   */
  readonly erased: ErasedUserStore | false;
  /**
   * Optional. The same `customerMetadata` the checkout functions and the subscription sync use. When set, the handler fetches the customer the object names and
   * stores nothing unless the customer carries every one of these entries exactly; any other is skipped as `not_own_customer`. Use it when two apps share one Stripe
   * account. It needs `stripe.customers.retrieve` (the clients of the kit have it) and costs one customer fetch for each event.
   */
  readonly customerMetadata?: CustomerMetadata;
  /**
   * Optional, off by default; it adds to `customerMetadata` and does nothing without it. The user-to-customer mapping this deployment keeps (the store the
   * checkout functions use; only its `get` is called). With it, a customer without the `customerMetadata` entries still counts as this deployment's own when the
   * mapping holds that exact customer for the user id in the customer's own metadata. Only the mapping is read, never a stored customer record. Use it for
   * customers made before `customerMetadata` was set.
   */
  readonly customerMapping?: CustomerMapping;
}

const INVOICE_ID = /^in_[A-Za-z0-9_]{1,200}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9_]{1,200}$/;

function objectId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  return typeof object === 'object' && object !== null
    ? (object as { id?: unknown }).id
    : undefined;
}

function subscriptionId(event: WebhookEvent): unknown {
  const data = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const object = (data as { object?: unknown }).object;
  if (typeof object !== 'object' || object === null) return undefined;
  return subscriptionRefOfInvoice(object as Record<string, unknown>);
}

const stringOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;

/**
 * The handlers for invoices, to be passed as `handlers` to the webhook handler: `invoice.paid`, `invoice.payment_failed`, `invoice.finalized`, `invoice.voided`, `invoice.marked_uncollectible`, `invoice.payment_action_required` and, when the Stripe client can preview an invoice, `invoice.upcoming`.
 *
 * An event only says which invoice changed. The handler fetches the invoice from Stripe again and writes what Stripe says now, never
 * what the event body says. The user id comes from the subscription metadata snapshot on the invoice. An invoice with no user id, an
 * object that is not in the mode of the client and one that is not the invoice the event named are skipped with a code and nothing is written.
 * The invoice link, email and address are never read into the document. The subscription id is stored as a reference only.
 *
 * `invoice.payment_action_required` sets `paymentActionRequired` to true on the invoice document only while the fetched invoice is `open` (never on a paid,
 * void or uncollectible one). `invoice.payment_failed` on an invoice that is still `open` leaves the stored flag as it was (false when nothing is stored); every other
 * invoice event sets it to false, so the flag follows the last write. `invoice.upcoming` carries no invoice that could be fetched, so the handler reads only the
 * subscription id from the event, asks Stripe to preview that subscription's next invoice, and writes it under the document id
 * `upcoming_<subscription id>` with the status `upcoming`; the next preview replaces it. A preview fetched before the stored one is not written.
 * When Stripe has no next invoice to preview (`invoice_upcoming_none`), a stored preview is removed, on the revision read before the fetch
 * like a write, so a preview written after that fetch began stays; with no stored preview the event is skipped as `no_upcoming_invoice`.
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
  const store = input.invoices as Partial<InvoiceStore> | undefined;
  if (typeof store?.revision !== 'function' || typeof store.apply !== 'function') {
    throw new TypeError('invoices must provide revision and apply');
  }
  assertErasedChoice(input.erased);
  const isOwn = ownCustomerCheck(input.stripe, input.customerMetadata, input.customerMapping);
  const now = input.now ?? Date.now;
  const mode = clientMode(input.stripe);

  const forEvent =
    (paymentActionRequired: boolean, keepFlag = false): EventHandler =>
    async (event) => {
      const id = objectId(event);
      if (typeof id !== 'string' || !INVOICE_ID.test(id)) return { skipped: 'no_invoice_id' };
      return retryOnConflict(() => syncInvoice(id, paymentActionRequired, keepFlag));
    };

  /** One attempt: the revision, then the fetch, then the write. */
  async function syncInvoice(id: string, paymentActionRequired: boolean, keepFlag: boolean) {
    const revision = await input.invoices.revision(id); // read before the fetch
    const observedAt = now();
    const invoice = await orGone(() => input.stripe.invoices.retrieve(id));
    if (invoice === undefined) return { skipped: 'invoice_gone' }; // Stripe no longer has it: nothing to retry
    const refused = modeRefusal(invoice.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (invoice.id !== id) return { skipped: 'object_mismatch' };
    const uid = (
      invoice.subscription_metadata as Partial<Record<string, string>> | null | undefined
    )?.['firebaseUid'];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (isOwn !== undefined && !(await isOwn(stringOrUndefined(invoice.customer)))) {
      return { skipped: 'not_own_customer' };
    }
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const state: InvoiceState = {
      status: invoice.status ?? 'draft',
      amountDue: invoice.amount_due,
      amountPaid: invoice.amount_paid,
      currency: invoice.currency,
      firebaseUid: uid,
      ...(typeof invoice.customer === 'string' ? { customerId: invoice.customer } : {}),
      ...(typeof invoice.subscription === 'string' ? { subscriptionId: invoice.subscription } : {}),
      // The event type alone is not proof: a paid, void or uncollectible invoice needs no action, whatever event arrives late.
      paymentActionRequired: paymentActionRequired && invoice.status === 'open',
      // A failed payment on an open invoice does not say the customer's action is done: the stored flag stays.
      ...(keepFlag && invoice.status === 'open' ? { keepPaymentAction: true } : {}),
      created: invoice.created,
      observedAt,
    };
    const written = await input.invoices.apply(id, state, revision);
    return written === 'conflict' ? written : undefined;
  }
  const handler = forEvent(false);
  const handlers: Record<string, EventHandler> = {
    'invoice.paid': handler,
    'invoice.payment_failed': forEvent(false, true),
    'invoice.finalized': forEvent(false, true),
    'invoice.voided': handler,
    'invoice.marked_uncollectible': handler,
    'invoice.payment_action_required': forEvent(true),
  };
  const createPreview = input.stripe.invoices.createPreview?.bind(input.stripe.invoices);
  if (createPreview !== undefined) {
    handlers['invoice.upcoming'] = async (event) => {
      const subscription = subscriptionId(event);
      if (typeof subscription !== 'string' || !SUBSCRIPTION_ID.test(subscription))
        return { skipped: 'no_subscription_id' };
      return retryOnConflict(() => syncUpcoming(subscription, createPreview));
    };
  }
  /** One attempt at the preview of a subscription's next invoice. */
  async function syncUpcoming(
    subscription: string,
    createPreview: (params: { subscription: string }) => Promise<InvoiceObject>,
  ) {
    const revision = await input.invoices.revision(`upcoming_${subscription}`);
    const observedAt = now();
    let next;
    try {
      next = await orGone(() => createPreview({ subscription }));
    } catch (error) {
      // Stripe has no next invoice to preview, for example for a subscription that ends or has ended: a stored preview no longer applies.
      if (errorCodeOf(error) !== 'invoice_upcoming_none') throw error;
      const removed = await input.invoices.removePreview?.(`upcoming_${subscription}`, revision);
      if (removed === 'conflict') return removed;
      return removed === 'removed' ? undefined : { skipped: 'no_upcoming_invoice' };
    }
    if (next === undefined) return { skipped: 'subscription_gone' };
    const refused = modeRefusal(next.livemode, mode);
    if (refused !== undefined) return { skipped: refused };
    if (next.subscription !== subscription) return { skipped: 'object_mismatch' };
    const uid = (next.subscription_metadata as Partial<Record<string, string>> | null)?.[
      'firebaseUid'
    ];
    if (!isUserId(uid)) return { skipped: 'no_user_id' };
    if (isOwn !== undefined && !(await isOwn(stringOrUndefined(next.customer)))) {
      return { skipped: 'not_own_customer' };
    }
    if (await isErased(input.erased, uid)) return { skipped: 'user_erased' };
    const written = await input.invoices.apply(
      `upcoming_${subscription}`,
      {
        status: 'upcoming',
        amountDue: next.amount_due,
        amountPaid: next.amount_paid,
        currency: next.currency,
        firebaseUid: uid,
        ...(typeof next.customer === 'string' ? { customerId: next.customer } : {}),
        subscriptionId: subscription,
        paymentActionRequired: false,
        created: next.created,
        observedAt,
      },
      revision,
    );
    return written === 'conflict' ? written : undefined;
  }
  return withModeOnHandlers(mode, handlers);
}
