// The title and body of an upstream issue: plain facts only (what changed, the source, the part of the kit, the date read). Every piece
// of fetched text goes through the text module first, and the excerpt sits inside a code fence.
import { clean, safeTitle, keyOf, marker, sourceMarker } from './upstream-text.mjs';

/** The title and body of the issue for one change. Plain facts only: what changed, the source, the part of the kit, the date read. */
export function buildIssue(source, entry, { today, first }) {
  const key = keyOf(source.id, entry.id);
  let title;
  let what;
  if (source.kind === 'atom') {
    const version = entry.title.split(' ')[0];
    title = /^[A-Za-z0-9._+-]{1,40}$/.test(version)
      ? `${source.label} ${version} released`
      : `${source.label}: a new release`;
    what = `${source.label} published a new release.`;
  } else if (source.kind === 'rss') {
    title = `${source.label}: ${safeTitle(entry.title) || 'new post'}`;
    what = `${source.label} published a new post.`;
  } else if (entry.date) {
    title = `${source.label}: new entry on ${entry.date}`;
    what = `${source.label} has a new dated entry.`;
  } else {
    title = `${source.label}: headings ${first ? 'recorded' : 'changed'}`;
    what = first
      ? `The headings of ${source.label} as of this reading, recorded as the starting point.`
      : `The headings of ${source.label} changed.`;
  }
  const excerpt = [clean(entry.title, 120), clean(entry.text, 300)]
    .filter((part, i) => part && (i === 0 || part !== clean(entry.title, 120)))
    .join('\n');
  const body = [
    what,
    '',
    '```',
    excerpt,
    '```',
    '',
    `Source: ${source.url}`,
    `May affect: ${source.affects}`,
    `Date read: ${today}`,
    '',
    marker(key),
    sourceMarker(source.id),
  ].join('\n');
  return { title, body, key };
}
