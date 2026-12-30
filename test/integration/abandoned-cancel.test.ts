import Stripe from 'stripe';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { STRIPE_API_VERSION, createStripeClient } from '../../src/checkout/stripe-client.js';
import { TAG_KEY, createCleanup, integrationKey, runTag, waitFor } from './support.js';
import { belongsTo, claim, ifOwned, owned } from './own.js';

const key = integrationKey();

// The cancel of an abandoned payment sheet subscription (`cancelAbandonedAfterMinutes`) against the Stripe TEST API, through the kit's own client:
// only a first payment that still waits for a payment method may be ended; a payment that has started, a trial and a paid subscription are left
// as they are. Everything it creates is tagged and removed.
describe.skipIf(key === undefined)('abandoned subscription cancel: Stripe test API', () => {
  const cleanup = createCleanup();
  const tag = runTag();
  let stripe: Stripe;
  let price: string;
  let customer: string;
  const client = createStripeClient(key ?? '');

  beforeAll(async () => {
    stripe = new Stripe(key ?? '', { apiVersion: STRIPE_API_VERSION, maxNetworkRetries: 3 });
    const product = await stripe.products.create({
      name: `kit integration abandoned cancel ${tag}`,
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive product', () =>
      ifOwned(stripe.products, product.id, (one) => stripe.products.update(one, { active: false })),
    );
    const made = await stripe.prices.create({
      product: product.id,
      unit_amount: 800,
      currency: 'eur',
      recurring: { interval: 'month' },
      metadata: { [TAG_KEY]: tag },
    });
    cleanup.add('archive price', () =>
      ifOwned(stripe.prices, made.id, (one) => stripe.prices.update(one, { active: false })),
    );
    price = made.id;
    const buyer = await stripe.customers.create({ metadata: { [TAG_KEY]: tag } });
    cleanup.add('delete customer', () =>
      ifOwned(stripe.customers, buyer.id, (one) => stripe.customers.del(one)),
    );
    customer = buyer.id;
  });

  afterAll(async () => {
    await cleanup.run();
  });

  const subscribe = async (extra: Stripe.SubscriptionCreateParams | object = {}) =>
    stripe.subscriptions.create({
      customer: await owned(stripe.customers, customer),
      items: [{ price }],
      payment_behavior: 'default_incomplete',
      metadata: { [TAG_KEY]: tag },
      expand: ['latest_invoice.payments'],
      ...extra,
    });
  const invoiceOf = (sub: Stripe.Subscription): Stripe.Invoice =>
    sub.latest_invoice as Stripe.Invoice;

  it('ends a first payment that waits for a payment method: the subscription expires and the invoice is void', async () => {
    const sub = await subscribe({ payment_settings: { payment_method_types: ['card'] } });
    expect(sub.status).toBe('incomplete');
    expect(await client.subscriptions.firstPayment?.(sub.id)).toMatchObject({
      paymentStatus: 'requires_payment_method',
    });
    await client.subscriptions.cancelUnpaid?.(sub.id);
    const after = await stripe.subscriptions.retrieve(sub.id);
    expect(after.status).toBe('incomplete_expired');
    expect((await stripe.invoices.retrieve(invoiceOf(sub).id)).status).toBe('void');
  });

  it('leaves a subscription with a free trial as it is', async () => {
    const sub = await subscribe({ trial_period_days: 7 });
    expect(sub.status).toBe('trialing');
    await expect(client.subscriptions.cancelUnpaid?.(sub.id)).rejects.toThrow(
      'not waiting for a first payment',
    );
    expect((await stripe.subscriptions.retrieve(sub.id)).status).toBe('trialing');
  });

  it('leaves a payment that needs the buyer to act as it is', async () => {
    const method = await stripe.paymentMethods.attach('pm_card_threeDSecure2Required', {
      customer: await owned(stripe.customers, customer),
    });
    const sub = await subscribe({
      default_payment_method: method.id,
      payment_settings: { payment_method_types: ['card'] },
    });
    await expect(client.subscriptions.cancelUnpaid?.(sub.id)).rejects.toThrow('has been started');
    expect((await stripe.subscriptions.retrieve(sub.id)).status).toBe('incomplete');
    expect((await stripe.invoices.retrieve(invoiceOf(sub).id)).status).toBe('open');
  });

  // In test mode a SEPA Direct Debit payment that is processing makes the subscription `active` with the invoice still open, so the state
  // "incomplete with a processing payment" cannot be reached here. What is proven is that nothing is cancelled.
  it('leaves a SEPA Direct Debit payment that is processing as it is', async () => {
    const sub = await subscribe({ payment_settings: { payment_method_types: ['sepa_debit'] } });
    const payment = invoiceOf(sub).payments?.data[0]?.payment.payment_intent;
    const intent = typeof payment === 'string' ? payment : (payment?.id ?? '');
    const method = await stripe.paymentMethods.create({
      type: 'sepa_debit',
      sepa_debit: { iban: 'DE89370400440532013000' },
      billing_details: { name: 'Test Buyer', email: 'buyer@example.com' },
    });
    await stripe.paymentIntents.confirm(
      await claim(stripe.paymentIntents, intent, belongsTo(customer)),
      {
        payment_method: method.id,
        mandate_data: {
          customer_acceptance: {
            type: 'online',
            online: { ip_address: '127.0.0.1', user_agent: 'kit integration test' },
          },
        },
      },
    );
    await waitFor(
      async () =>
        (await stripe.subscriptions.retrieve(sub.id)).status === 'active' ? true : undefined,
      'the subscription to leave incomplete',
      60_000,
    );
    await expect(client.subscriptions.cancelUnpaid?.(sub.id)).rejects.toThrow();
    const after = await stripe.subscriptions.retrieve(sub.id);
    expect(['canceled', 'incomplete_expired']).not.toContain(after.status);
    expect((await stripe.invoices.retrieve(invoiceOf(sub).id)).status).not.toBe('void');
  });
});
