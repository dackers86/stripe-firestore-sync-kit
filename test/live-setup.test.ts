import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const file = resolve(root, 'docs/live-setup.md');
const page = existsSync(file) ? readFileSync(file, 'utf8') : '';

/** Every client factory of the source that takes a key, with the Stripe calls its own file makes. */
const clients = readdirSync(resolve(root, 'src'), { recursive: true, encoding: 'utf8' })
  .filter((name) => name.endsWith('.ts'))
  .map((name) => read(`src/${name}`))
  .filter((source) => source.includes('new Stripe('))
  .map((source) => ({
    factory: /export function (create\w+)\(\s*secretKey/.exec(source)?.[1] ?? '',
    calls: [...source.matchAll(/\bstripe((?:\.[a-zA-Z]+){2,4})\(/g)].map((m) =>
      (m[1] ?? '').slice(1),
    ),
  }));

const rows = page.split('\n').filter((line) => /^\|[^|]*`create\w+`/.test(line));

describe('docs/live-setup.md: permissions', () => {
  it('has a row for every client that takes a key, naming each Stripe call it makes', () => {
    expect(clients.length).toBeGreaterThan(10);
    for (const { factory, calls } of clients) {
      const row = rows.find((line) => line.includes(`\`${factory}\``));
      expect(row, factory).toBeDefined();
      for (const call of calls) expect(row, `${factory} ${call}`).toContain(`\`${call}\``);
    }
  });

  it('marks every row verified or not verified, and claims no permission as verified', () => {
    for (const row of rows) expect(row).toMatch(/\| Not verified \|$/);
    expect(page).toMatch(/no restricted key has been tried/i);
  });
});

describe('docs/live-setup.md: operating', () => {
  it('has the steps, and says in each what the kit does not do', () => {
    for (const heading of [
      '## Separate projects',
      '## Restricted key permissions',
      '## Rotate keys and signing secrets',
      '## Watch for failed and queued events',
      '## Replay events',
      '## Expiry and backups',
      '## Rate limiting',
    ]) {
      const start = page.indexOf(`\n${heading}\n`);
      expect(start, heading).toBeGreaterThan(0);
      const end = page.indexOf('\n## ', start + 1);
      expect(page.slice(start, end === -1 ? undefined : end), heading).toContain(
        'The kit does not',
      );
    }
  });

  it('cites only Stripe and Firebase pages, and links only to files that exist', () => {
    for (const [, url = ''] of page.matchAll(/\]\((https?:[^)]+)\)/g)) {
      expect(url).toMatch(/^https:\/\/(docs\.stripe\.com|firebase\.google\.com)\//);
      expect(read('docs/SOURCES.md'), url).toContain(url.split('#')[0]);
    }
    for (const [, link = ''] of page.matchAll(/\]\((?!https?:|#)([^)#]+)/g)) {
      expect(existsSync(resolve(dirname(file), link)), link).toBe(true);
    }
  });

  it('is linked from the deployment checklist', () => {
    expect(read('docs/deployment-checklist.md')).toContain('(live-setup.md)');
  });
});

describe('the shipped installation guide', () => {
  const section = (page: string, heading: string, next: string) =>
    page.slice(page.indexOf(heading) + heading.length, page.indexOf(next)).trim();

  it('lists the same restricted key permissions as the live setup page', () => {
    const guide = read('docs/installation-guide.md');
    const live = read('docs/live-setup.md');
    const shipped = section(guide, '### Restricted key permissions', '\n## 2. Secrets');
    expect(shipped).toContain('| Erasure and the user-deleted handler');
    expect(shipped).toBe(
      section(live, '## Restricted key permissions', '## Rotate keys and signing secrets'),
    );
  });
});
