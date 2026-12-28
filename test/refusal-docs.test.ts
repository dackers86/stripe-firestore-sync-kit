import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('the pages say what an app needs to know about checkout', () => {
  it('troubleshooting says what to show for each refusal and where the status is read', () => {
    const page = read('docs/troubleshooting.md');
    const start = page.indexOf('**What to show for each refusal.**');
    expect(start).toBeGreaterThan(0);
    const text = page.slice(
      start,
      page.indexOf('**A customer deleted in the Stripe Dashboard.**', start),
    );
    for (const phrase of [
      '`stripeSubscriptions`',
      '`past_due` or `unpaid`',
      '`createPortalSession`',
      '`payment_pending`',
      '`session_conflict`',
    ]) {
      expect(text, phrase).toContain(phrase);
    }
  });

  it('the guide says who owns the buyer email and never to match by email', () => {
    const guide = read('docs/installation-guide.md');
    expect(guide).toContain(
      "**The buyer's email.** By default the kit makes the Stripe customer without an email.",
    );
    expect(guide).toContain('Never match a user to a customer by email address');
  });

  it('the guide and the claims page say access can start before a bank debit has settled', () => {
    expect(read('docs/installation-guide.md')).toContain(
      '**Access can start before a bank debit has settled.**',
    );
    expect(read('okf/concepts/claims-and-entitlements.md')).toContain(
      'before the money has arrived',
    );
  });

  it('the function kit setup page says its checkout has switches for tax and promotion codes, and no trial or discount setting', () => {
    const page = read('docs/function-kit-setup.md');
    expect(page).toContain(
      "The kit's checkout has two switches, for automatic tax and promotion codes",
    );
    expect(page).toContain('and no settings for a trial or a discount');
  });
});
