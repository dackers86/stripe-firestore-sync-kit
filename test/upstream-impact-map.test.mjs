import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { IMPACT_MAP } from '../scripts/upstream-impact-map.mjs';
import { SOURCES } from '../scripts/upstream-sources.mjs';

describe('the impact map', () => {
  it('names only files and folders that exist, so the table cannot rot', () => {
    const missing = IMPACT_MAP.flatMap((row) =>
      [...row.src, ...row.concepts, ...row.tests]
        .filter((path) => !existsSync(path))
        .map((path) => `${row.id}: ${path}`),
    );
    expect(missing).toEqual([]);
  });

  it('has rows with a unique id and every field the draft needs', () => {
    expect(new Set(IMPACT_MAP.map((row) => row.id)).size).toBe(IMPACT_MAP.length);
    for (const row of IMPACT_MAP) {
      expect(row.id, row.id).toMatch(/^[a-z-]{2,40}$/);
      expect(row.area.length, row.id).toBeGreaterThan(5);
      expect(row.src.length, row.id).toBeGreaterThan(0);
      expect(row.concepts.length, row.id).toBeGreaterThan(0);
      expect(row.tests.length, row.id).toBeGreaterThan(0);
      expect(row.suggest.length, row.id).toBeGreaterThan(20);
      for (const word of row.keywords) expect(word, row.id).toBe(word.toLowerCase());
    }
  });

  it('names only sources that the watcher reads, and gives each source a row, except the Firebase blog, which is matched by its words', () => {
    const ids = new Set(SOURCES.map((s) => s.id));
    const named = IMPACT_MAP.flatMap((row) => row.sources);
    for (const id of named) expect(ids.has(id), id).toBe(true);
    const without = SOURCES.map((s) => s.id).filter((id) => !named.includes(id));
    expect(without).toEqual(['firebase-blog']);
  });
});
