// Watches upstream Stripe and Firebase changes and opens one issue per change.
//
// Usage: node scripts/upstream-watch.mjs [--dry-run] [--repo owner/name] [--since YYYY-MM-DD]
//
// It reads ten public sources (four GitHub release feeds, the Firebase blog feed and five pages without a feed), builds a key per change,
// skips every change that an issue already carries (open or closed), and opens one issue per new change with the label `upstream-change`.
// A dry run prints what would be opened and writes nothing. Nothing is written to the repository. Fetched text is treated as untrusted:
// it is parsed with plain string rules, never run, and everything that reaches an issue is stripped of markup, links, mentions and
// references and cut to a fixed length. The only command it starts is `gh`, with an argument list and no shell.
import { keyOf } from './upstream-text.mjs';
import { PRERELEASE, SOURCES, extractEntries } from './upstream-sources.mjs';
import { buildIssue } from './upstream-issue.mjs';

/** Changes dated before this day are history, not news: they are not reported. */
export const INSTALL_DATE = '2026-11-19';
export const MAX_NEW = 5;
export const FAILURES_BEFORE_ISSUE = 3;

/**
 * One run. `fetchText(url)` and `gh` (listIssues, createIssue, ensureLabel) are injected so tests need no network.
 * @returns {Promise<object>} counts: opened, wouldOpen, alreadySeen, beforeInstall, prereleasesSkipped, leftForNextRun, failed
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
  for (const issue of existing) {
    for (const m of String(issue.body ?? '').matchAll(/<!-- upstream:([0-9a-f]{12}) -->/g))
      seen.add(m[1]);
    for (const m of String(issue.body ?? '').matchAll(/<!-- upstream-source:([a-z-]{1,40}) -->/g))
      withSource.add(m[1]);
  }
  const result = {
    opened: 0,
    wouldOpen: 0,
    alreadySeen: 0,
    beforeInstall: 0,
    prereleasesSkipped: 0,
    leftForNextRun: 0,
    failed: [],
  };
  const candidates = [];

  for (const [order, source] of sources.entries()) {
    let entries;
    try {
      entries = extractEntries(source, await fetchText(source.url));
      if (entries.length === 0) throw new Error('no entries found');
    } catch {
      result.failed.push(source.id);
      log(`cannot read ${source.id}`);
      continue;
    }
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

  log(
    `${dryRun ? 'dry run: ' : ''}${result.opened + result.wouldOpen} issue(s), ${result.alreadySeen} already seen, ${result.failed.length} source(s) not read`,
  );
  return result;
}
