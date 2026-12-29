// The main entry: the three functions that an installed kit deploys, and two optional ones that are empty (they deploy nothing) unless `ENABLE_CONFIRM_CHECKOUT` or `ENABLE_SCHEDULED_BACKFILL` is `on`. The library is the `./lib` entry, which declares no setting and no
// function; the functions take two of its names, createCheckoutSession and createPortalSession.
export {
  confirmCheckoutSession,
  createCheckoutSession,
  createPortalSession,
  recoverMissedEvents,
  stripeWebhook,
} from './kit/index.js';
