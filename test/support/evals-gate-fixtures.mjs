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
/** The reasons that a guided run broke, and how often, in the baseline (the largest of its runs) and in a run that is more than 10 worse. */
export const BASE_REASONS = { 'pr-testing-few-checks': 20, 'wrong-scope': 12, 'commit-format': 15 };
export const WORSE_REASONS = { ...BASE_REASONS, 'pr-testing-few-checks': 31 };
export const guidance = {
  standardsBlock: 'a'.repeat(40),
  template: 'b'.repeat(40),
  skill: 'c'.repeat(40),
};

/** The records of one gate run (worse: true makes one reason 11 above the baseline), and the baseline file with two runs behind it. */
export const records = ({
  std = 30,
  reasons,
  worse = false,
  tasks = {},
  extra = [],
  over = {},
} = {}) => [
  {
    kind: 'standards',
    ...facts,
    ...over,
    arms: standards(std),
    reasons: { guided: reasons ?? (worse ? WORSE_REASONS : BASE_REASONS) },
  },
  { kind: 'smoke', ...facts, ...over, arms: smoke(tasks) },
  ...extra,
];
export const baselineFile = (over = {}) => ({
  schemaVersion: 1,
  baseline: {
    ...facts,
    guidance,
    standards: { guided: { runs: 2, passed: [30, 28], reasons: BASE_REASONS } },
    smoke: smoke(),
    ...over,
  },
});
