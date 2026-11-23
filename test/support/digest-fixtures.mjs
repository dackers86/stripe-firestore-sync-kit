export const NOW = Date.parse('2026-11-30T12:00:00Z');
export const DAY = 86_400_000;
export const day = (ms) => new Date(ms).toISOString().slice(0, 10);

/** A run function for the scorecard's local sensors: the checkers answer, everything else cannot start. */
export const run = async (file, args) => {
  const key = `${file} ${args.join(' ')}`;
  if (key.includes('standards-check.mjs commits'))
    return { code: 0, output: 'commits: 0 violation(s)' };
  if (key.includes('standards-check.mjs hygiene'))
    return { code: 0, output: 'hygiene: 0 violation(s)' };
  if (key.includes('check-licences')) return { code: 0, output: '1 packages, 0 failure(s)' };
  throw new Error('could not start');
};
export const noFiles = () => {
  throw new Error('ENOENT');
};
export const REPORT = JSON.stringify({
  files: {
    'src/a.ts': {
      mutants: [
        { status: 'Killed' },
        { status: 'Killed' },
        {
          status: 'Survived',
          location: { start: { line: 1, column: 1 } },
          mutatorName: 'X',
          replacement: 'y',
        },
        {
          status: 'NoCoverage',
          location: { start: { line: 2, column: 1 } },
          mutatorName: 'X',
          replacement: 'y',
        },
      ],
    },
  },
});
export const readText = (path) => {
  if (path === 'reports/mutation/mutation.json') return REPORT;
  throw new Error('ENOENT');
};
export const runs = [
  {
    databaseId: 4242,
    conclusion: 'success',
    createdAt: '2026-11-27T05:43:00Z',
    status: 'completed',
    headBranch: 'main',
    displayTitle: 'private words',
  },
];
export const labelled = (n) =>
  Array.from({ length: n }, (_, i) => ({
    number: i + 1,
    title: 'SECRET ISSUE TITLE',
    body: 'SECRET ISSUE BODY',
  }));
export const retro = [
  { number: 219, title: 'okf: the root index points to every folder', state: 'OPEN' },
  { number: 212, title: 'okf-check: warn on pull requests', state: 'OPEN' },
  { number: 188, title: 'Test scripts: lock', state: 'CLOSED' },
];
export function fakeGh(over = {}) {
  const calls = [];
  const gh = async (args) => {
    calls.push(args);
    const text = args.join(' ');
    if (text.includes('run list')) return JSON.stringify(over.runs ?? runs);
    if (text.includes('--label upstream-change'))
      return JSON.stringify(over.labelled ?? labelled(3));
    if (text.includes('--label retro')) return JSON.stringify(over.retro ?? retro);
    throw new Error('unexpected call');
  };
  return { gh, calls };
}
export const text = (lines) => lines.join('\n');
export const base = { run, readText, statMs: () => NOW - 3 * DAY, now: NOW };
