import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const guide = readFileSync('docs/installation-guide.md', 'utf8');

describe('the installation guide on a purchase made as a guest', () => {
  it('says a purchase stays on the user id it was made with and who moves it', () => {
    expect(guide).toContain('**A purchase stays on the user id it was made with.**');
    expect(guide).toContain('stays on the guest id');
    expect(guide).toContain('Moving a purchase to the new id is your own step');
  });

  it('points to a section and a page that exist', () => {
    expect(guide).toContain('(#moving-existing-customers)');
    expect(guide).toMatch(/^### Moving existing customers$/m);
    expect(guide).toContain('https://firebase.google.com/docs/auth/web/anonymous-auth');
  });
});
