import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The installation guide says which Stripe objects carry the user id in metadata, which of them the kit sets itself, and what happens without it.
const guide = readFileSync(
  join(import.meta.dirname, '..', 'docs', 'installation-guide.md'),
  'utf8',
);
const section = guide.slice(
  guide.indexOf('### Linking Stripe objects to a user'),
  guide.indexOf('## 4. Firestore rules'),
);

describe('the guide on linking Stripe objects to a user', () => {
  it('has the subsection before section 4', () => {
    expect(section.length).toBeGreaterThan(200);
  });

  it('names each object that carries firebaseUid and says which the kit sets', () => {
    for (const name of [
      'Customer',
      'Checkout session',
      'PaymentIntent',
      'Subscription',
      'Invoice',
    ]) {
      expect(section, name).toContain(name);
    }
    expect(section).toMatch(/The kit: /);
    expect(section).toMatch(/no_user_id/);
    expect(section).toMatch(/no_uid/);
  });

  it('marks what it cannot confirm as not verified', () => {
    expect(section).toMatch(/not verified/i);
  });
});
