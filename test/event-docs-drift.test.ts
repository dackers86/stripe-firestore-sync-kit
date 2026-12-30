import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createCatalogueHandlers } from '../src/catalogue/handlers.js';
import { createCustomerRecordHandlers } from '../src/customers/handlers.js';
import { createEntitlementHandlers } from '../src/entitlements/handlers.js';
import { createFirestoreInvoiceStore } from '../src/invoices/firestore-invoice-store.js';
import { createInvoiceHandlers } from '../src/invoices/handlers.js';
import { createFlagHandlers } from '../src/payments/flag-handlers.js';
import { createPaymentHandlers } from '../src/payments/handlers.js';
import { createSessionHandlers } from '../src/payments/session-handlers.js';
import { SUBSCRIPTION_EVENT_TYPES } from '../src/subscriptions/sync.js';
import { createFakePaymentDb } from './support/fake-payment-db.js';

const SECTION = 'Event types without a handler';
const FILE = 'docs/features.md';

/**
 * The event types named in the first column of the table under the heading "Event types without a handler" of docs/features.md. The table ends at the
 * next heading.
 */
export function documentedUnhandled(markdown: string): string[] {
  const start = markdown.indexOf(`## ${SECTION}`);
  if (start === -1) return [];
  const rest = markdown.slice(start + 3);
  const end = rest.indexOf('\n## ');
  const body = end === -1 ? rest : rest.slice(0, end);
  return body
    .split('\n')
    .map((line) => /^\| `([a-z_.]+)`\s*\|/.exec(line)?.[1])
    .filter((type): type is string => type !== undefined)
    .sort();
}

/**
 * What is wrong between the docs list and the handler registry, one line per event type, naming the type, the section and the file and nothing else: a type
 * that the docs list as unhandled but that has a handler, and a type that was left without a handler on purpose (`expected`) but is missing from the docs list.
 */
export function driftProblems(
  documented: readonly string[],
  registered: readonly string[],
  expected: readonly string[],
): string[] {
  const problems: string[] = [];
  for (const type of documented) {
    if (registered.includes(type)) {
      problems.push(
        `${type} has a handler but is listed in "${SECTION}" in ${FILE}: update that section`,
      );
    }
  }
  for (const type of expected) {
    if (!documented.includes(type)) {
      problems.push(
        `${type} has no handler but is not listed in "${SECTION}" in ${FILE}: update that section`,
      );
    }
  }
  return problems;
}

describe('documentedUnhandled and driftProblems', () => {
  const doc = [
    '# Features',
    `## ${SECTION}`,
    '| Event type | What | Why |',
    '| --- | --- | --- |',
    '| `b.second` | x | y |',
    '| `a.first`      | x | y |',
    'text with `not.a.row` in it',
    '## Next section',
    '| `c.other` | x | y |',
  ].join('\n');

  it('reads the first column of the table of that section only, sorted, and nothing after the next heading', () => {
    expect(documentedUnhandled(doc)).toEqual(['a.first', 'b.second']);
    expect(documentedUnhandled('# no such section')).toEqual([]);
    expect(documentedUnhandled(`## ${SECTION}\n| \`last.one\` | x | y |`)).toEqual(['last.one']);
  });

  it('says nothing when the documented list and the registry agree', () => {
    expect(driftProblems(['a.first', 'b.second'], ['x.handled'], ['a.first', 'b.second'])).toEqual(
      [],
    );
  });

  it('names the type and the section when a listed type has a handler, and when a type is missing from the list', () => {
    expect(driftProblems(['a.first'], ['a.first'], ['a.first'])).toEqual([
      `a.first has a handler but is listed in "${SECTION}" in ${FILE}: update that section`,
    ]);
    expect(driftProblems([], [], ['a.first'])).toEqual([
      `a.first has no handler but is not listed in "${SECTION}" in ${FILE}: update that section`,
    ]);
  });

  it('says only the type, the section and the file, never anything else', () => {
    const [one] = driftProblems(['t.y'], ['t.y'], []);
    expect(one).toBe(
      `t.y has a handler but is listed in "${SECTION}" in ${FILE}: update that section`,
    );
  });
});

/** Every event type that a handler of the kit registers, read from the registries themselves. */
const unused = () => Promise.reject(new Error('not called'));
function registeredTypes(): string[] {
  const types = new Set<string>(SUBSCRIPTION_EVENT_TYPES);
  const groups: Record<string, unknown>[] = [
    createInvoiceHandlers({
      erased: false,
      stripe: { invoices: { retrieve: unused, createPreview: unused } }, // createPreview makes the builder register invoice.upcoming too
      invoices: createFirestoreInvoiceStore(createFakePaymentDb()),
    }),
    createPaymentHandlers({
      erased: false,
      stripe: { paymentIntents: { retrieve: unused } },
      payments: { revision: () => Promise.resolve('absent'), apply: unused },
    }),
    createSessionHandlers({
      erased: false,
      stripe: { checkout: { sessions: { retrieve: unused } } },
      sessions: { revision: () => Promise.resolve('absent'), apply: unused },
    }),
    createFlagHandlers({
      erased: false,
      stripe: {
        charges: { retrieve: unused },
        disputes: { retrieve: unused },
        paymentIntents: { retrieve: unused },
        refunds: { retrieve: unused },
      },
      flags: {
        revision: () => Promise.resolve({ refund: 'absent', dispute: 'absent' }),
        applyFlags: unused,
      },
    }),
    createCustomerRecordHandlers({
      erased: false,
      stripe: { customers: { retrieve: unused }, taxIds: { list: unused } },
      customers: { revision: unused, apply: unused, markDeleted: unused, applyTaxIds: unused },
    }),
    createCatalogueHandlers({
      stripe: { products: { retrieve: unused }, prices: { retrieve: unused } },
      catalogue: {
        applyProduct: unused,
        applyPrice: unused,
        productRevision: unused,
        priceRevision: unused,
        getProduct: unused,
        getPrice: unused,
      },
    }),
    createEntitlementHandlers({
      erased: false,
      stripe: { customers: { retrieve: unused }, entitlements: { listActive: unused } },
      entitlements: { revision: unused, apply: unused, clearCustomer: unused },
    }),
  ];
  for (const group of groups) for (const type of Object.keys(group)) types.add(type);
  return [...types].sort();
}

/** The event types that were left without a handler on purpose when this guard was written. */
const EXPECTED = [
  'charge.dispute.funds_reinstated',
  'charge.dispute.funds_withdrawn',
  'invoice.created',
  'invoice.deleted',
  'invoice.sent',
];

/** Quoted strings in `src` that look like an event type but are not one: a field path of an API answer and an expand path. */
const NOT_EVENT_TYPES = new Set([
  'data.tiers',
  'data.currency_options',
  'latest_invoice.confirmation_secret',
  'latest_invoice.payment_intent',
]);

/** Every quoted string of the shape `word.word` (more dots allowed) in the source files, so a type that a builder registers behind an optional gate cannot be missed. */
function quotedTypesInSource(dir: string): string[] {
  const found = new Set<string>();
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(join(current, entry.name));
      else if (entry.name.endsWith('.ts')) {
        const text = readFileSync(join(current, entry.name), 'utf8');
        for (const m of text.matchAll(/'([a-z_]+(?:\.[a-z_]+)+)'/g)) found.add(m[1] ?? '');
      }
    }
  };
  walk(dir);
  return [...found].filter((type) => !NOT_EVENT_TYPES.has(type)).sort();
}

describe('the registry the test builds', () => {
  it('holds the types that a builder registers only behind an optional part, such as invoice.upcoming', () => {
    expect(registeredTypes()).toContain('invoice.upcoming');
    expect(registeredTypes()).toContain('customer.tax_id.created');
  });

  it('holds every event type that the source names in quotes, so the registry is the same as the real one', () => {
    const named = quotedTypesInSource('src');
    expect(named.length).toBeGreaterThan(25);
    const registered = registeredTypes();
    expect(named.filter((type) => !registered.includes(type))).toEqual([]);
  });
});

describe('the handler registry and the docs list of event types without a handler', () => {
  it('agree: a type listed as unhandled has no handler, and every type that has none on purpose is listed', () => {
    const registered = registeredTypes();
    expect(registered.length).toBeGreaterThan(20); // the registry was really read
    const documented = documentedUnhandled(readFileSync(FILE, 'utf8'));
    expect(documented.length, `no table found under "${SECTION}" in ${FILE}`).toBeGreaterThan(0);
    expect(driftProblems(documented, registered, EXPECTED)).toEqual([]);
  });
});
