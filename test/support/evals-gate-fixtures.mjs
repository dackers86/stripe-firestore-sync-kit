// Fixtures for the tests of the gate comparison: the records of a gate run and the baseline file that holds the same numbers.
export const TASKS = [
  't01-body-limit-boundary',
  't02-signature-header-list',
  't03-queued-record-expiry',
];
export const cell = (over = {}) => ({
  runs: 3,
  hidden: 3,
  suite: 3,
  standards: 3,
  scope: 3,
  finished: 3,
  reasons: [],
  ...over,
});
export const smoke = (over = {}) => ({
  guided: Object.fromEntries(TASKS.map((t) => [t, cell(over[t] ?? {})])),
});
export const facts = {
  model: 'qwen3.5:9b',
  modelDigest: 'a'.repeat(12),
  temperature: 0.7,
  repeats: 3,
};
export const standards = (passed, total = 36) => ({ guided: { passed, total } });

/** The records of one gate run, and the baseline file that holds the same numbers. */
export const records = ({ std = 30, tasks = {}, extra = [], over = {} } = {}) => [
  { kind: 'standards', ...facts, ...over, arms: standards(std) },
  { kind: 'smoke', ...facts, ...over, arms: smoke(tasks) },
  ...extra,
];
export const baselineFile = (over = {}) => ({
  schemaVersion: 1,
  baseline: { ...facts, standards: standards(30), smoke: smoke(), ...over },
});
