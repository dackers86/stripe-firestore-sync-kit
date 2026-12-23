import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as kit from '../src/index.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string): string => readFileSync(resolve(root, path), 'utf8');
const guide = read('docs/installation-guide.md');
const start = guide.indexOf('### Customer portal (`createPortalSession`)');
const section = guide.slice(start, guide.indexOf('\n### ', start + 4));

describe('the customer portal in the installation guide', () => {
  it('has its own parameter section, which names the client factory and the Dashboard step', () => {
    expect(start).toBeGreaterThan(0);
    expect(section).toContain('createPortalStripeClient(secretKey)');
    expect(guide).toContain(
      '(https://docs.stripe.com/customer-management/integrate-customer-portal)',
    );
  });

  it('lists every option of the function', () => {
    const rows = [...section.matchAll(/^\| `(\w+)` /gm)].map((match) => match[1]);
    expect(rows).toEqual(['stripe', 'store', 'returnUrls', 'configuration', 'log']);
  });

  it('lists every refusal the function can answer', () => {
    const source = read('src/portal/create-session.ts');
    const union = /export type PortalErrorCode =([^;]+);/.exec(source)?.[1] ?? '';
    const codes = [...union.matchAll(/'([a-z_]+)'/g)].map((match) => match[1] ?? '');
    expect(codes.length).toBeGreaterThan(5);
    for (const code of codes) expect(section, code).toContain(`\`${code}\``);
  });

  it('states defaults and refusals of the options as the code has them', () => {
    const client = { billingPortal: { sessions: { create: () => Promise.reject(new Error()) } } };
    const base = { stripe: client, store: { get: () => Promise.resolve(undefined) } };
    const returnUrls = ['https://app.example.com/account'];
    expect(kit.definePortalConfig({ ...base, returnUrls }).configuration).toBeUndefined();
    for (const bad of [[], ['http://app.example.com/a'], ['https://app.example.com/a#b']]) {
      expect(() => kit.definePortalConfig({ ...base, returnUrls: bad })).toThrow(TypeError);
    }
    expect(() => kit.definePortalConfig({ ...base, returnUrls, configuration: 'cfg_1' })).toThrow(
      TypeError,
    );
  });

  it('no page says the portal is not part of the kit', () => {
    const pages = ['README.md', ...readdirSync(resolve(root, 'docs')).map((n) => `docs/${n}`)];
    for (const page of pages.filter((name) => name.endsWith('.md'))) {
      for (const line of read(page).split('\n')) {
        if (/portal/i.test(line)) expect(line, page).not.toContain('not part of the kit');
      }
    }
  });
});

describe('what is said about the portal configuration', () => {
  const concept = read('okf/concepts/portal-session.md');
  const setup = concept.slice(
    concept.indexOf('## Set up the portal first'),
    concept.indexOf('## What one call does'),
  );

  it('separates what Stripe documents from what was only reported, with the date read', () => {
    expect(setup).toContain('read 26 Nov 2026');
    expect(setup).toContain('Not verified');
    expect(setup).toContain('uses the default configuration');
    expect(setup).toContain(
      'The Dashboard supports creating and updating the default configuration',
    );
    expect(read('src/portal/create-session.ts')).not.toContain('creates and updates');
  });

  it('claims on no page or comment that a saved configuration is required', () => {
    for (const page of [
      'docs/installation-guide.md',
      'docs/features.md',
      'okf/concepts/portal-session.md',
      'src/portal/create-session.ts',
    ]) {
      expect(read(page), page).not.toMatch(/must (have been saved|be configured)|First save/);
    }
  });
});

describe('the portal concept matches the code: a callable wraps it, and a test calls the test API', () => {
  const concept = read('okf/concepts/portal-session.md');

  it('does not say the portal is not wired into a callable function', () => {
    expect(concept).not.toContain('is not wired into a callable Cloud Function');
    expect(read('src/kit/index.ts')).toContain('answerPortal');
  });

  it('does not say a call against the test API is not verified: the integration suite makes one', () => {
    expect(concept).not.toContain("a call against Stripe's test sandbox");
    expect(read('test/integration/portal.test.ts')).toContain('against the Stripe test API');
  });
});
