import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pages = ['docs/installation-guide.md', 'docs/mobile-payment-sheet.md'];
const PARTS = [
  'createCheckoutSession',
  'createPortalSession',
  'createPaymentSheet',
  'createSubscriptionSheet',
];

/** The code blocks of a page, with the page's name, that call one of the parts that must be given `erased`. */
function samples(): { page: string; part: string; code: string }[] {
  const found: { page: string; part: string; code: string }[] = [];
  for (const page of pages) {
    const text = readFileSync(resolve(root, page), 'utf8');
    for (const [, code = ''] of text.matchAll(/```ts\n([\s\S]*?)\n```/g)) {
      for (const part of PARTS) if (code.includes(`${part}({`)) found.push({ page, part, code });
    }
  }
  return found;
}

/** The text of the call: from the opening of `part({` to its closing `})`. */
function callOf(code: string, part: string): string {
  const start = code.indexOf(`${part}({`);
  const end = code.indexOf('\n  });', start);
  return code.slice(start, end < 0 ? undefined : end);
}

describe('the pasted samples that make a checkout, a portal or a payment sheet', () => {
  const all = samples();

  it('are found (the test is not empty)', () => {
    expect(all.map((s) => s.part).sort()).toEqual([
      'createCheckoutSession',
      'createPaymentSheet',
      'createPortalSession',
      'createSubscriptionSheet',
    ]);
  });

  it.each(all)('$page: the $part sample passes `erased`', ({ code, part }) => {
    expect(callOf(code, part)).toMatch(/\n\s+erased[:,]/);
  });

  it('the checkout and portal functions build the erased store from a secret listed in their `secrets`', () => {
    for (const { code, part } of all.filter((s) => s.page === 'docs/installation-guide.md')) {
      expect(code, part).toContain('createFirestoreErasedStore(');
      expect(code, part).toMatch(/secrets: \[[^\]]*erasedKey[^\]]*\]/);
    }
  });
});
