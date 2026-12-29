// The main entry: the three functions that an installed kit deploys, and `confirmCheckoutSession`, which is empty (it deploys nothing) unless `ENABLE_CONFIRM_CHECKOUT` is `on`. The library is the `./lib` entry, which declares no setting and no
// function; the functions take two of its names, createCheckoutSession and createPortalSession.
export {
  confirmCheckoutSession,
  createCheckoutSession,
  createPortalSession,
  stripeWebhook,
} from './kit/index.js';
