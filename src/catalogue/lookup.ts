import type { CheckoutMode, PriceCatalogue } from '../checkout/types.js';
import type { CatalogueStore } from './types.js';

/**
 * A price catalogue for Checkout, read from the synced documents. A price may be sold when its document is active and not deleted, and the document
 * of its product exists, is active and is not deleted (a product that was never synced is not sellable). A one-time price is sold in payment mode and a
 * recurring price in subscription mode; any other type is not sold. A metered price is answered `unsupported`: Checkout takes no quantity for it. Reads only.
 */
export function createCatalogueLookup(
  catalogue: Pick<CatalogueStore, 'getPrice' | 'getProduct'>,
): PriceCatalogue {
  const store = catalogue as Partial<CatalogueStore> | undefined;
  if (typeof store?.getPrice !== 'function' || typeof store.getProduct !== 'function') {
    throw new TypeError('catalogue must provide getPrice and getProduct');
  }
  return {
    async lookup(priceId): Promise<CheckoutMode | 'unsupported' | undefined> {
      const price = await catalogue.getPrice(priceId);
      if (price?.['active'] !== true || price['deleted'] === true) return undefined;
      const productId = price['productId'];
      if (typeof productId !== 'string') return undefined;
      const product = await catalogue.getProduct(productId);
      if (product?.['active'] !== true || product['deleted'] === true) return undefined;
      switch (price['type']) {
        case 'one_time':
          return 'payment';
        case 'recurring':
          return price['usageType'] === 'metered' ? 'unsupported' : 'subscription';
        default:
          return undefined;
      }
    },
  };
}
