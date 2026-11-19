import { describe, expect, it } from 'vitest';

describe('the emulator environment', () => {
  it('points the Firestore client at the local emulator and a demo project', () => {
    expect(process.env['FIRESTORE_EMULATOR_HOST']).toMatch(/^127\.0\.0\.1:\d+$/);
    expect(process.env['GCLOUD_PROJECT'] ?? 'demo-stripe-kit').toMatch(/^demo-/);
  });
});
