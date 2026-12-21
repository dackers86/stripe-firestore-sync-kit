/**
 * A product id can be the integrator's own: Stripe allows letters, numbers, `_` and `-`. Each id is also a Firestore document id, so the names
 * Firestore reserves (`__x__`) are left out.
 */
export const PRODUCT_ID = /^(?!__.*__$)[A-Za-z0-9_-]{1,200}$/;
/** Only `price_` ids can be sold by the kit, so an old plan id is not kept. */
export const PRICE_ID = /^price_[A-Za-z0-9_]{1,200}$/;
