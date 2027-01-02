// Changelog check (standard library only): fails when CHANGELOG.md has no Unreleased heading, or more than one, or a version section above an Unreleased section that still has notes (the release tool adds its section on top). Each change is added under
// that heading until a release moves it, so a missing heading means a change has nowhere to go. It prints only the problem, never the text. An Unreleased entry marked **Breaking also needs a "### Upgrade notes" block in that section.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

/** The heading line of the unreleased section: `## [Unreleased]` or `## Unreleased`. */
export const UNRELEASED_HEADING = /^## \[?Unreleased\]?[ \t]*$/i;

/** -> [problem] for the text of a changelog; empty when it has exactly one Unreleased heading. */
export function checkChangelog(text) {
  const headings = text.split(/\r?\n/).filter((line) => UNRELEASED_HEADING.test(line)).length;
  if (headings === 0) return ['CHANGELOG.md has no "## [Unreleased]" heading'];
  if (headings > 1) return [`CHANGELOG.md has ${String(headings)} Unreleased headings: keep one`];
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((line) => UNRELEASED_HEADING.test(line));
  const above = lines.slice(0, at).some((line) => /^## /.test(line));
  if (above) {
    const rest = lines.slice(at + 1);
    const next = rest.findIndex((line) => /^## /.test(line));
    const body = next === -1 ? rest : rest.slice(0, next);
    if (body.some((line) => line.trim() !== '')) {
      return [
        'CHANGELOG.md has a version section above "## [Unreleased]" while Unreleased still has notes: move the notes under the new version',
      ];
    }
  }
  const body = unreleasedBody(lines, at);
  const breaking = body.some((line) => /\*\*Breaking\b/.test(line));
  if (breaking && !body.some((line) => /^### Upgrade notes[ \t]*$/.test(line))) {
    return [
      'CHANGELOG.md marks an Unreleased entry as Breaking but has no "### Upgrade notes" block',
    ];
  }
  return [];
}

/** The lines of the Unreleased section: from its heading to the next level-two heading. */
function unreleasedBody(lines, at) {
  const rest = lines.slice(at + 1);
  const next = rest.findIndex((line) => /^## /.test(line));
  return next === -1 ? rest : rest.slice(0, next);
}

/** -> exit code: 0 one Unreleased heading, 1 a problem or no changelog file. */
export function run({ root, out = console.log, err = console.error }) {
  let text;
  try {
    text = readFileSync(join(root, 'CHANGELOG.md'), 'utf8');
  } catch {
    err('check:changelog: CHANGELOG.md is missing');
    return 1;
  }
  const problems = checkChangelog(text);
  for (const problem of problems) err(`check:changelog: ${problem}`);
  if (problems.length === 0) out('check:changelog: one Unreleased heading');
  return problems.length ? 1 : 0;
}

if (isMain(import.meta.url)) {
  process.exitCode = run({ root: join(fileURLToPath(new URL('.', import.meta.url)), '..') });
}
