import type { ProductObject, ProductState } from './types.js';

const NAME_MAX = 200;
const DESCRIPTION_MAX = 500;

/** Plain catalogue text: control characters become spaces, runs of white space collapse, and the text is cut to `max`. */
function text(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const spaced = Array.from(value, (ch) => {
    const code = ch.codePointAt(0) ?? 0;
    return code < 32 || (code >= 127 && code <= 159) ? ' ' : ch;
  }).join('');
  const plain = spaced.replace(/\s+/g, ' ').trim();
  return plain.length > max ? plain.slice(0, max) : plain;
}

/** The part of a fetched product the kit keeps. */
export function productState(product: ProductObject, observedAt: number): ProductState {
  const description = text(product.description, DESCRIPTION_MAX);
  return {
    name: text(product.name, NAME_MAX),
    active: product.active,
    description: description === '' ? null : description,
    defaultPriceId: typeof product.default_price === 'string' ? product.default_price : null,
    created: product.created,
    deleted: false,
    observedAt,
  };
}
