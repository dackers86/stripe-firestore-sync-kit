// Drafts an impact note for an upstream change: which part of the kit it may touch, the files and tests to look at, a suggested test and a severity.
// It is deterministic: no model and no network. The note is a local file that a person reads; nothing is filed, no code is edited, and no command is
// started. The words of a change are matched against the table in upstream-impact-map.mjs. Fetched text is untrusted, so only fixed sentences, the safe
// issue title and a cleaned excerpt in a code fence reach a draft (the same text rules as an issue).
//
// Usage: node scripts/upstream-impact.mjs --items <file.json> --out <dir> [--today YYYY-MM-DD]
//   <file.json> is a list of { "source": "<source id>", "entry": { "id", "title", "date", "text" } }, the shape that the watcher reads.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { buildIssue } from './upstream-issue.mjs';
import { IMPACT_MAP } from './upstream-impact-map.mjs';
import { SOURCES } from './upstream-sources.mjs';
import { clean, keyOf } from './upstream-text.mjs';
import { isMain } from './is-main.mjs';

const MAX_ROWS = 4;
/** Words that make a change high severity: something is going away or changing under the kit. */
const HIGH_WORDS =
  /\b(breaking|removed|removal|deprecated|deprecation|end of life|sunset|no longer)\b/i;
/** A release `x.0.0` is a major version. */
const MAJOR_VERSION = /^v?(\d+)\.0\.0(?:\D|$)/;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hasWord = (text, word) =>
  new RegExp(`(?:^|[^a-z0-9])${escapeRegex(word)}(?:$|[^a-z0-9])`).test(text);

/** The rows of the table that a change may touch: rows of its source first, then rows whose words it contains. */
export function matchRows(source, entry, map = IMPACT_MAP) {
  const text = clean(`${entry.title} ${entry.text ?? ''}`, 3000).toLowerCase();
  const hits = [];
  for (const [order, row] of map.entries()) {
    const bySource = row.sources.includes(source.id);
    const words = row.keywords.filter((word) => hasWord(text, word));
    if (bySource || words.length > 0) hits.push({ row, bySource, words, order });
  }
  hits.sort(
    (a, b) =>
      Number(b.bySource) - Number(a.bySource) ||
      b.words.length - a.words.length ||
      a.order - b.order,
  );
  return hits.slice(0, MAX_ROWS);
}

/** `high` when something is going away or a major version is out, `medium` for any other change that maps to the kit, `low` when nothing maps. */
export function severityOf(entry, hits) {
  if (hits.length === 0) return { level: 'low', reason: 'no area of the kit matches it' };
  const text = `${entry.title} ${entry.text ?? ''}`;
  if (HIGH_WORDS.test(text))
    return { level: 'high', reason: 'its text speaks of a breaking, removed or deprecated part' };
  if (MAJOR_VERSION.test(String(entry.title).split(' ')[0] ?? ''))
    return { level: 'high', reason: 'it is a new major version' };
  return {
    level: 'medium',
    reason: 'it maps to the kit and nothing in it says that something is removed',
  };
}

/** The draft for one change: { name, text, mapped, severity, areas }. `name` is a safe file name. */
export function buildDraft(source, entry, { today }) {
  const key = keyOf(source.id, entry.id);
  const hits = matchRows(source, entry);
  const severity = severityOf(entry, hits);
  const { title } = buildIssue(source, entry, { today, first: false });
  const heading = clean(entry.title, 120);
  const body = clean(entry.text ?? '', 300);
  const excerpt = body && body !== heading ? [heading, body] : [heading];
  const lines = [
    `# Impact note (draft): ${title}`,
    '',
    'Status: draft. Written by `scripts/upstream-impact.mjs` from the table in `scripts/upstream-impact-map.mjs`. Nothing was filed and no code was changed.',
    '',
    `- Source: ${source.label}`,
    `- Date read: ${today}`,
    `- Severity: ${severity.level} (${severity.reason})`,
    '',
    '## What changed',
    '',
    '```',
    ...excerpt,
    '```',
    '',
  ];
  if (hits.length === 0) {
    lines.push(
      '## Impact',
      '',
      'No mapping: this change matches no area in the table in `scripts/upstream-impact-map.mjs`. Read it, then close it as not relevant or add a row to the table.',
    );
  } else {
    lines.push('## Impact', '');
    for (const { row, bySource, words } of hits) {
      const why = bySource
        ? `a change in ${source.label}`
        : `its text names ${words.map((w) => `"${w}"`).join(', ')}`;
      lines.push(`- ${row.area}: ${why}.`);
    }
    lines.push('', '## Files to look at', '');
    for (const { row } of hits) {
      lines.push(`- ${row.area}`);
      for (const path of [...row.src, ...row.concepts]) lines.push(`  - \`${path}\``);
    }
    lines.push('', '## Suggested test', '');
    for (const { row } of hits) {
      lines.push(`- ${row.area}: ${row.suggest}`);
      for (const path of row.tests) lines.push(`  - \`${path}\``);
    }
  }
  return {
    name: `${today}-${source.id}-${key}.md`,
    text: `${lines.join('\n')}\n`,
    mapped: hits.length > 0,
    severity: severity.level,
    areas: hits.map((h) => h.row.id),
  };
}

/** Saves the drafts as files in `dir` (made if missing) and returns their names. The only write this module makes. */
export async function writeDrafts(dir, drafts) {
  await mkdir(dir, { recursive: true });
  for (const draft of drafts) {
    if (!/^[0-9-]{10}-[a-z-]{1,40}-[0-9a-f]{12}\.md$/.test(draft.name))
      throw new Error('unsafe draft name');
    await writeFile(join(dir, draft.name), draft.text, 'utf8');
  }
  return drafts.map((d) => d.name);
}

const USAGE = 'usage: upstream-impact --items <file.json> --out <dir> [--today YYYY-MM-DD]';

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--items' && argv[i + 1]) out.items = argv[++i];
    else if (a === '--out' && argv[i + 1]) out.out = argv[++i];
    else if (a === '--today' && /^\d{4}-\d{2}-\d{2}$/.test(argv[i + 1] ?? ''))
      out.today = argv[++i];
    else throw new Error(USAGE);
  }
  if (!out.items || !out.out) throw new Error(USAGE);
  return out;
}

/** The items of a saved file, checked: each names a known source and has an entry with an id and a title. */
export function readItems(json, sources = SOURCES) {
  if (!Array.isArray(json)) throw new Error('the items file must hold a list');
  return json.map((item) => {
    const source = sources.find((s) => s.id === item?.source);
    const entry = item?.entry;
    if (!source || typeof entry?.id !== 'string' || typeof entry.title !== 'string')
      throw new Error('each item needs a known source and an entry with an id and a title');
    return {
      source,
      entry: {
        id: entry.id,
        title: entry.title,
        date: entry.date ?? null,
        text: String(entry.text ?? ''),
      },
    };
  });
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
    const today = options.today ?? new Date().toISOString().slice(0, 10);
    const items = readItems(JSON.parse(await readFile(options.items, 'utf8')));
    const drafts = items.map(({ source, entry }) => buildDraft(source, entry, { today }));
    const names = await writeDrafts(options.out, drafts);
    for (const draft of drafts)
      console.log(
        `${draft.name}: ${draft.severity}, ${draft.mapped ? draft.areas.join(', ') : 'no mapping'}`,
      );
    console.log(
      `${names.length} draft(s) written to ${options.out}; ${drafts.filter((d) => !d.mapped).length} with no mapping`,
    );
    return 0;
  } catch (error) {
    console.error(`upstream-impact: ${error.message}`);
    return 1;
  }
}

if (isMain(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
