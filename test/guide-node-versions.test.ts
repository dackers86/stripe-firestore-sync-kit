import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const guide = readFileSync(resolve(root, 'docs/installation-guide.md'), 'utf8');
const ci = readFileSync(resolve(root, '.github/workflows/ci.yml'), 'utf8');

describe('the installation guide names the Node versions the CI tests', () => {
  it('lists the same versions as the gates matrix of ci.yml', () => {
    const matrix = /node:\s*\[([\d,\s]+)\]/.exec(ci)?.[1];
    expect(matrix).toBeDefined();
    const versions = (matrix ?? '')
      .split(',')
      .map((v) => v.trim())
      .filter(Boolean);
    expect(guide).toContain(`The kit's CI tests Node ${versions.join(' and ')}`);
  });
});
