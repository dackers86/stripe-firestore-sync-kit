// Watches upstream Stripe and Firebase changes and opens one issue per change.
//
// Usage: node scripts/upstream-watch.mjs [--dry-run] [--repo owner/name] [--since YYYY-MM-DD]
//
// It reads ten public sources (four GitHub release feeds, the Firebase blog feed and five pages without a feed), builds a key per change,
// skips every change that an issue already carries (open or closed), and opens one issue per new change with the label `upstream-change`.
// A dry run prints what would be opened and writes nothing. Nothing is written to the repository. Fetched text is treated as untrusted:
// it is parsed with plain string rules, never run, and everything that reaches an issue is stripped of markup, links, mentions and
// references and cut to a fixed length. The only command it starts is `gh`, with an argument list and no shell.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keyOf } from './upstream-text.mjs';
import { PRERELEASE, SOURCES, extractEntries } from './upstream-sources.mjs';
import {
  buildIssue,
  failureIssue,
  readCounters,
  sortedJson,
  statusBody,
} from './upstream-issue.mjs';

/** Changes dated before this day are history, not news: they are not reported. */
export const INSTALL_DATE = '2026-11-19';
export const MAX_NEW = 5;
export const FAILURES_BEFORE_ISSUE = 3;
const LABEL = 'upstream-change';
const STATUS_TITLE = 'Upstream watcher status';

/**
 * One run. `fetchText(url)` and `gh` (listIssues, createIssue, ensureLabel, findStatus, saveStatus) are injected so tests need no network.
 * @returns {Promise<object>} counts: opened, wouldOpen, alreadySeen, beforeInstall, prereleasesSkipped, leftForNextRun, failed, failureIssues
 */
export async function run({
  fetchText,
  gh,
  now = Date.now(),
  installDate = INSTALL_DATE,
  cap: limit = MAX_NEW,
  dryRun = false,
  log = console.log,
  sources = SOURCES,
}) {
  const today = new Date(now).toISOString().slice(0, 10);
  const existing = await gh.listIssues();
  const seen = new Set();
  const withSource = new Set();
  const openFailures = new Set();
  for (const issue of existing) {
    for (const m of String(issue.body ?? '').matchAll(/<!-- upstream:([0-9a-f]{12}) -->/g))
      seen.add(m[1]);
    for (const m of String(issue.body ?? '').matchAll(/<!-- upstream-source:([a-z-]{1,40}) -->/g))
      withSource.add(m[1]);
    if (issue.state === 'open')
      for (const m of String(issue.body ?? '').matchAll(
        /<!-- upstream-failure:([a-z-]{1,40}) -->/g,
      ))
        openFailures.add(m[1]);
  }
  const status = await gh.findStatus();
  const counters = readCounters(status);
  const nextCounters = new Map(Object.entries(counters));
  const result = {
    opened: 0,
    wouldOpen: 0,
    alreadySeen: 0,
    beforeInstall: 0,
    prereleasesSkipped: 0,
    leftForNextRun: 0,
    failed: [],
    failureIssues: 0,
  };
  const candidates = [];

  for (const [order, source] of sources.entries()) {
    let entries;
    try {
      entries = extractEntries(source, await fetchText(source.url));
      if (entries.length === 0) throw new Error('no entries found');
    } catch {
      result.failed.push(source.id);
      nextCounters.set(source.id, (counters[source.id] ?? 0) + 1);
      log(`cannot read ${source.id}`);
      continue;
    }
    nextCounters.delete(source.id);
    for (const entry of entries) {
      if (source.kind === 'atom' && PRERELEASE.test(entry.title)) {
        result.prereleasesSkipped += 1;
        continue;
      }
      if (entry.date !== null && entry.date < installDate) {
        result.beforeInstall += 1;
        continue;
      }
      if (entry.date === null && source.kind !== 'page') {
        result.beforeInstall += 1;
        continue;
      }
      if (seen.has(keyOf(source.id, entry.id))) {
        result.alreadySeen += 1;
        continue;
      }
      candidates.push({ source, entry, order, first: !withSource.has(source.id) });
    }
  }

  candidates.sort(
    (a, b) => (a.entry.date ?? today).localeCompare(b.entry.date ?? today) || a.order - b.order,
  );
  const chosen = candidates.slice(0, limit);
  result.leftForNextRun = candidates.length - chosen.length;
  if (!dryRun && chosen.length > 0) await gh.ensureLabel();
  for (const { source, entry, first } of chosen) {
    const issue = buildIssue(source, entry, { today, first });
    if (dryRun) {
      result.wouldOpen += 1;
      log(`would open: ${issue.title}`);
      continue;
    }
    await gh.createIssue(issue);
    result.opened += 1;
    log(`opened: ${issue.title}`);
  }
  if (result.leftForNextRun > 0)
    log(
      `${result.leftForNextRun} more change(s) found, left for the next run (at most ${limit} issues per run)`,
    );

  for (const source of sources) {
    if (
      (nextCounters.get(source.id) ?? 0) >= FAILURES_BEFORE_ISSUE &&
      !openFailures.has(source.id)
    ) {
      result.failureIssues += 1;
      const issue = failureIssue(source, nextCounters.get(source.id), today);
      if (dryRun) log(`would open: ${issue.title}`);
      else {
        await gh.ensureLabel();
        await gh.createIssue(issue);
        log(`opened: ${issue.title}`);
      }
    }
  }
  const next = Object.fromEntries(nextCounters);
  if (!dryRun && sortedJson(next) !== sortedJson(counters)) await gh.saveStatus(statusBody(next));
  log(
    `${dryRun ? 'dry run: ' : ''}${result.opened + result.wouldOpen} issue(s), ${result.alreadySeen} already seen, ${result.failed.length} source(s) not read`,
  );
  return result;
}

const MAX_BYTES = 8_000_000;

/** A fetch of one https address as text: a time limit, a size limit, and nothing but a successful response. */
export function makeFetchText(fetchImpl = globalThis.fetch, { timeoutMs = 20_000 } = {}) {
  return async (url) => {
    if (!String(url).startsWith('https://')) throw new Error('only https addresses are read');
    const response = await fetchImpl(url, {
      headers: { 'user-agent': 'upstream-watch/1', accept: '*/*' },
      signal: globalThis.AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    if (response.url && !String(response.url).startsWith('https://'))
      throw new Error('redirected away from https');
    const text = await response.text();
    if (text.length > MAX_BYTES) throw new Error('response too large');
    return text;
  };
}

function defaultRunGh(args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'gh',
      args,
      { maxBuffer: 20_000_000, timeout: 60_000 },
      (error, stdout) => (error ? reject(new Error('gh failed')) : resolve(stdout)),
    );
    child.stdin?.end(input ?? '');
  });
}

/** The `gh` calls the script needs. `runGh(args, input)` is injected in tests; the default starts `gh` with an argument list and no shell. */
export function makeGh({ repo, runGh = defaultRunGh } = {}) {
  const withRepo = (args) => (repo ? [...args, '--repo', repo] : args);
  const list = async (extra) =>
    JSON.parse(
      await runGh(withRepo(['issue', 'list', ...extra, '--json', 'number,title,body,state'])),
    ).map((i) => ({
      number: i.number,
      title: i.title,
      body: i.body ?? '',
      state: String(i.state).toLowerCase(),
    }));
  const created = async (args, body) =>
    Number(
      /\/issues\/(\d+)/.exec(
        await runGh(withRepo(['issue', 'create', ...args, '--body-file', '-']), body),
      )?.[1],
    );
  return {
    ensureLabel: () =>
      runGh(
        withRepo([
          'label',
          'create',
          LABEL,
          '--force',
          '--description',
          'A change in something this repository depends on',
          '--color',
          'ededed',
        ]),
      ).then(() => undefined),
    listIssues: () => list(['--label', LABEL, '--state', 'all', '--limit', '1000']),
    createIssue: ({ title, body }) => created(['--title', title, '--label', LABEL], body),
    findStatus: async () =>
      (
        await list(['--state', 'open', '--limit', '5', '--search', `"${STATUS_TITLE}" in:title`])
      ).find((i) => i.title === STATUS_TITLE) ?? null,
    async saveStatus(body) {
      const found = await this.findStatus();
      if (found)
        await runGh(withRepo(['issue', 'edit', String(found.number), '--body-file', '-']), body);
      else await created(['--title', STATUS_TITLE], body);
    },
  };
}

const USAGE = 'usage: upstream-watch [--dry-run] [--repo owner/name] [--since YYYY-MM-DD]';

export function parseArgs(argv) {
  const out = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') out.dryRun = true;
    else if (a === '--repo' && /^[\w.-]+\/[\w.-]+$/.test(argv[i + 1] ?? '')) out.repo = argv[++i];
    else if (a === '--since' && /^\d{4}-\d{2}-\d{2}$/.test(argv[i + 1] ?? ''))
      out.installDate = argv[++i];
    else throw new Error(USAGE);
  }
  return out;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  try {
    await run({
      fetchText: makeFetchText(),
      gh: makeGh({ repo: options.repo }),
      dryRun: options.dryRun,
      ...(options.installDate ? { installDate: options.installDate } : {}),
    });
    return 0;
  } catch {
    console.error('upstream-watch: could not talk to GitHub');
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  process.exitCode = await main(process.argv.slice(2));
