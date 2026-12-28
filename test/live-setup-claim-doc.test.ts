import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const page = readFileSync(resolve(root, 'docs/live-setup.md'), 'utf8');
const section = page.slice(
  page.indexOf('## Moving a project from a test key to a live key'),
  page.indexOf('## Restricted key permissions'),
);
const text = section.replace(/\s+/g, ' ');

describe('the page on moving a project from a test key to a live key', () => {
  it('disables the test webhook endpoint before it deletes anything', () => {
    expect(text.indexOf('Disable the test-mode webhook endpoint')).toBeGreaterThan(0);
    expect(text.indexOf('Disable the test-mode webhook endpoint')).toBeLessThan(
      text.indexOf('delete the test-mode records'),
    );
  });

  it('removes only the kit claim, keeps the others, and does it before the live key is set', () => {
    expect(text).toContain('Remove only the claim the kit sets');
    expect(text).toContain('keep every other claim');
    expect(text).toContain('setting custom claims replaces the whole set');
    expect(text.indexOf("Remove the kit's paid claim")).toBeLessThan(
      text.indexOf('Replace the key'),
    );
  });

  it('says a signed-in user keeps the old claim until the token is refreshed, and how to force it', () => {
    expect(text).toContain('keeps the old claim in their ID token until the token is refreshed');
    expect(text).toContain('getIdToken(true)');
  });

  it('has a script that, run on users with claims, removes only the kit claim', async () => {
    const block = /```js\n([\s\S]*?)\n\s*```/.exec(section)?.[1] ?? '';
    const code = block
      .split('\n')
      .map((line) => line.replace(/^ {3}/, ''))
      .filter((line) => !line.startsWith('import '))
      .join('\n');
    const users = [
      { uid: 'a', customClaims: { subscription: true, admin: true } },
      { uid: 'b', customClaims: { subscription: 'pro' } },
      { uid: 'c', customClaims: { admin: true } },
      { uid: 'd' },
    ];
    const set = new Map<string, unknown>();
    const auth = {
      listUsers: (_max: number, token?: string) =>
        Promise.resolve(
          token === undefined
            ? { users: users.slice(0, 2), pageToken: 'next' }
            : { users: users.slice(2), pageToken: undefined },
        ),
      setCustomUserClaims: (uid: string, claims: unknown) => {
        set.set(uid, claims);
        return Promise.resolve();
      },
    };
    await (runInNewContext(`(async () => {\n${code}\n})()`, {
      initializeApp: () => undefined,
      getAuth: () => auth,
    }) as Promise<void>);
    expect([...set.entries()]).toEqual([
      ['a', { admin: true }],
      ['b', null],
    ]);
  });
});
