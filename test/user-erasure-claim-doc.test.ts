import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const page = readFileSync(new URL('../docs/user-erasure.md', import.meta.url), 'utf8');

describe('the erasure page on the access claim', () => {
  it('says the claim is cleared only when `claims` is passed, and what happens without it', () => {
    const text = page.replace(/\s+/g, ' ');
    expect(text).toContain('only when you pass `claims`');
    expect(text).toContain('`claimsCleared` is false');
    expect(text).toMatch(/keeps? the paid claim/);
    expect(text).toContain("clears the kit's custom claim when you pass `claims`");
    expect(text).toContain('as long as the account exists');
  });

  it('marks `claims` as optional but needed to clear the claim in the set-up example', () => {
    expect(page).toContain('claims: { auth }, // pass it to clear the access claim');
  });
});
