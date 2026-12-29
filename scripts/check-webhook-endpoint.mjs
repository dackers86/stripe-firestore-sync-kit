#!/usr/bin/env node
// `npm run webhook:check`: a read-only comparison of one Stripe webhook endpoint with what the kit runs. The operator runs it with a restricted
// key that can only read webhook endpoints; no workflow calls Stripe. It reports each difference and exits 1 on any:
//   - the endpoint is not enabled,
//   - its API version is not the one the kit pins,
//   - an event type of a part you use is not enabled, or an event type of no part you use is.
// The event types come from the table "Events to enable" in docs/installation-guide.md, so the table is the one list.
// It sends only GET requests, never prints or stores a key (not in an answer, an error or a log) and prints no body that Stripe sent back.
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, URLSearchParams } from 'node:url';
import { isMain } from './is-main.mjs';

const KEY_NAME = 'STRIPE_WEBHOOK_CHECK_KEY';
const KEY_SHAPE = /^rk_(test|live)_[A-Za-z0-9]{8,200}$/;
const EVENT_TYPE = /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/;
const USAGE =
  'usage: node scripts/check-webhook-endpoint.mjs --parts <part,part,...> (--url <endpoint url> | --id <we_...>) [--root <folder>]\n' +
  `The key comes from the variable ${KEY_NAME}: a restricted key (rk_test_ or rk_live_) with read access to webhook endpoints only.`;
const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.stripe.com/v1/webhook_endpoints';

/** The parts of the table "Events to enable" and the event types of each: `{ createPaymentHandlers: ['payment_intent.succeeded', ...] }`. */
export function readEventTable(guide) {
  const parts = {};
  for (const line of String(guide).split('\n')) {
    if (!line.startsWith('|')) continue;
    const cells = line
      .split('|')
      .slice(1, -1)
      .map((cell) => cell.trim());
    const part = /\(`(create[A-Za-z]+)`\)/.exec(cells[0] ?? '');
    if (part === null || cells[1] === undefined) continue;
    const types = [...cells[1].matchAll(/`([^`]+)`/g)]
      .map((match) => match[1])
      .filter((token) => EVENT_TYPE.test(token));
    if (types.length > 0) parts[part[1]] = [...new Set(types)];
  }
  return parts;
}

/** The API version the kit pins, read from its source. */
export function readPinnedVersion(source) {
  return /STRIPE_API_VERSION\s*=\s*'([^']+)'/.exec(String(source))?.[1];
}

/** The event types the chosen parts need. A part that the table does not know is reported, not skipped. */
export function expectedEvents(table, wanted) {
  const unknown = wanted.filter((name) => table[name] === undefined);
  const types = new Set(wanted.flatMap((name) => table[name] ?? []));
  return { types, unknown };
}

/** The differences between an endpoint (as Stripe's list returns it) and what is expected. An empty list is a match. */
export function compareEndpoint(endpoint, { types, pinnedVersion }) {
  const found = [];
  if (endpoint.status !== 'enabled') {
    found.push(`the endpoint is not enabled (status: ${safeText(endpoint.status)})`);
  }
  if (endpoint.api_version === null || endpoint.api_version === undefined) {
    found.push(
      `the endpoint sends events in the account's default API version, not in ${pinnedVersion}`,
    );
  } else if (endpoint.api_version !== pinnedVersion) {
    found.push(
      `the endpoint's API version is ${safeText(endpoint.api_version)}, the kit pins ${pinnedVersion}`,
    );
  }
  const enabled = Array.isArray(endpoint.enabled_events) ? endpoint.enabled_events : [];
  if (enabled.includes('*')) {
    found.push('the endpoint receives every event type (*): list the types of your parts instead');
  } else {
    for (const type of [...types].sort()) {
      if (!enabled.includes(type)) found.push(`missing event type: ${type}`);
    }
    for (const type of [...enabled].sort()) {
      if (typeof type === 'string' && !types.has(type)) {
        found.push(`event type of no chosen part: ${safeText(type)}`);
      }
    }
  }
  return found;
}

/** Text from Stripe that is safe to print: short, with only the characters of an identifier or a version. */
function safeText(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_.*:-]{1,80}$/.test(value)
    ? value
    : '(unreadable)';
}

/**
 * Reads the endpoints of the account with GET requests and returns the one that matches. `fetcher` is `fetch` by default; a test passes a fake.
 * Only the status code of a failed answer is reported.
 */
export async function findEndpoint({ key, url, id, fetcher = globalThis.fetch }) {
  let after;
  for (let page = 0; page < 20; page += 1) {
    const query = new URLSearchParams({ limit: '100' });
    if (after !== undefined) query.set('starting_after', after);
    let response;
    try {
      response = await fetcher(`${API}?${query.toString()}`, {
        method: 'GET',
        headers: { authorization: `Bearer ${key}` },
      });
    } catch {
      return { error: 'Stripe could not be reached' };
    }
    if (!response.ok) {
      return {
        error:
          response.status === 401 || response.status === 403
            ? `Stripe refused the key (HTTP ${String(response.status)}): it needs read access to webhook endpoints`
            : `Stripe answered HTTP ${String(response.status)}`,
      };
    }
    let list;
    try {
      list = await response.json();
    } catch {
      return { error: 'the answer of Stripe could not be read' };
    }
    const data = Array.isArray(list?.data) ? list.data : [];
    const hit = data.find((endpoint) =>
      id === undefined ? endpoint.url === url : endpoint.id === id,
    );
    if (hit !== undefined) return { endpoint: hit };
    if (list?.has_more !== true || data.length === 0) break;
    after = data[data.length - 1].id;
  }
  return { error: 'no endpoint of the account matches the url or id given' };
}

function parseArguments(argv) {
  const options = { root: defaultRoot };
  const names = { '--parts': 'parts', '--url': 'url', '--id': 'id', '--root': 'root' };
  for (let at = 0; at < argv.length; at += 2) {
    const name = names[argv[at]];
    const value = argv[at + 1];
    if (name === undefined || typeof value !== 'string' || value === '') return null;
    options[name] = value;
  }
  if (typeof options.parts !== 'string') return null;
  if ((options.url === undefined) === (options.id === undefined)) return null;
  return options;
}

/** Runs the check and returns `{ code, lines }`: 0 when the endpoint matches, 1 on any difference or error, 2 for a wrong use. */
export async function run(argv, env, fetcher = globalThis.fetch) {
  const options = parseArguments(argv);
  if (options === null) return { code: 2, lines: [USAGE] };
  const key = env[KEY_NAME];
  if (typeof key !== 'string' || !KEY_SHAPE.test(key)) {
    return {
      code: 2,
      lines: [
        `FAIL key: ${KEY_NAME} is not set to a restricted key (rk_test_ or rk_live_). Next: create a restricted key in the Stripe Dashboard with read access to webhook endpoints only, and put it in that variable in your shell`,
      ],
    };
  }
  let guide;
  let source;
  try {
    guide = readFileSync(join(options.root, 'docs', 'installation-guide.md'), 'utf8');
    source = readFileSync(join(options.root, 'src', 'checkout', 'stripe-client.ts'), 'utf8');
  } catch {
    return {
      code: 2,
      lines: [
        'FAIL files: docs/installation-guide.md or the pinned version could not be read. Next: run it from the root of the kit',
      ],
    };
  }
  const table = readEventTable(guide);
  const pinnedVersion = readPinnedVersion(source);
  if (pinnedVersion === undefined || Object.keys(table).length === 0) {
    return {
      code: 2,
      lines: [
        'FAIL files: the event table or the pinned version was not found in this copy of the kit',
      ],
    };
  }
  const wanted = options.parts
    .split(',')
    .map((name) => name.trim())
    .filter((name) => name !== '');
  const { types, unknown } = expectedEvents(table, wanted);
  if (wanted.length === 0 || unknown.length > 0) {
    return {
      code: 2,
      lines: [
        `FAIL parts: ${unknown.map(safeText).join(', ') || 'none given'} is not a part of the table. Known parts: ${Object.keys(table).join(', ')}`,
      ],
    };
  }
  const result = await findEndpoint({ key, url: options.url, id: options.id, fetcher });
  if (result.error !== undefined) return { code: 1, lines: [`FAIL endpoint: ${result.error}`] };
  const found = compareEndpoint(result.endpoint, { types, pinnedVersion });
  if (found.length === 0) {
    return {
      code: 0,
      lines: [
        `ok endpoint: enabled, API version ${pinnedVersion}, ${String(types.size)} event types match`,
      ],
    };
  }
  return { code: 1, lines: found.map((line) => `FAIL ${line}`) };
}

if (isMain(import.meta.url)) {
  const { code, lines } = await run(process.argv.slice(2), process.env);
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
