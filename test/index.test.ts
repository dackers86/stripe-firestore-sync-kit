import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION, type KitPlaceholder } from '../src/index.js';

describe('index', () => {
  it('exports a version equal to the package.json version', () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
      version: string;
    };
    expect(VERSION).toBe(pkg.version);
  });

  it('exports a placeholder type that carries the version', () => {
    const placeholder: KitPlaceholder = { version: VERSION };
    expect(placeholder.version).toBe(VERSION);
  });
});
