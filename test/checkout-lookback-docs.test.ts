import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('the pages say how far back a subscription checkout reads', () => {
  it('the guide names the 48 hours and the threat model names the cost of a call', () => {
    const guide = read('docs/installation-guide.md');
    expect(guide).toContain('The sessions are those of the last 48 hours only');
    expect(read('docs/threat-model.md')).toContain('the last 48 hours');
  });
});
