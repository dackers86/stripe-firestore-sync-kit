/**
 * How long one try of a Stripe call may take in a Stripe client of the kit (the webhook handlers, Checkout, the portal and both sheets), in milliseconds. The Stripe library's own default is 80 seconds,
 * longer than the function's time limit, so a slow Stripe API would hold an inline delivery until the platform stopped it; Stripe then
 * delivers the event again. See https://github.com/stripe/stripe-node#configuration.
 */
export const HANDLER_STRIPE_TIMEOUT_MS = 10_000;
