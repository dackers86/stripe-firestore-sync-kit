# Mutation testing

Coverage shows which lines the tests run, not whether they would notice a bug. Mutation testing changes the source in small ways (a `>` becomes `>=`, a condition becomes `true`) and runs the tests against each change, called a mutant. A mutant that makes a test fail is killed. One that no test notices survives, and each survivor is a place where a bug could go unseen. This repository uses [Stryker](https://stryker-mutator.io/) with its Vitest runner, as a development tool only: it is not part of the package (the package still supports Node 20 or later) and it is not a gate. In CI, the `mutation` workflow runs it on a pull request that changes `src/` or `test/`, on the changed source files: the summary is on the run page and the report is an artifact. The job does not fail for survivors or for a tool failure, and a run that does not finish in 7 minutes is stopped and says so. There is no target score yet; a target is set when there is a run to base it on.

## Run it

You need Node 22 or later and `npm ci`. No key, network or emulator is needed. A mutant is judged by the unit tests alone: tests on the Firestore emulator or against Stripe are not run by it.

```sh
npm run test:mutation
```

It mutates the files under `src/` that differ from `origin/main` (committed or not) and prints a summary. It does not mutate `src/index.ts` (it only re-exports) or declaration files. A run takes a few minutes for a few files. Options, after `--`:

- `--base <ref>` compares with another ref.
- `--files src/a.ts,src/b.ts` mutates exactly these files.
- `--from-report <file>` prints the summary of an existing report and runs nothing; the last run writes `reports/mutation/mutation.json`.
- `--markdown <file>` also appends the summary as markdown to a file, for a CI step summary: the counts in a table, the files that were mutated and the survivors by file and line (at most 30 files). It holds counts only, never a percentage and never the text a mutation put in the code.

A run is heavy: run one at a time, and not together with the emulator tests. Results are kept in `reports/stryker-incremental.json`, which is git-ignored with the rest of `reports/` and `.stryker-tmp/`; nothing from a run is committed. After adding a test, delete that file before the next run, because it can keep the earlier result for a file whose test changed.

## Read the summary

This is the real output of a run on one file, `src/webhook/compose.ts`, with its survivors cut to the first:

```
Mutants: 42 in total
  killed: 36
  timed out (counted as caught): 0
  survived: 6
  no test covers them: 0
  could not run (compile or runtime error): 0
  ignored: 0

Survivors (6):
  src/webhook/compose.ts
    line 24, column 30: ConditionalExpression -> true (survived)
```

The counts come first. The score counts the mutants that could run: killed and timed out ones against those plus survivors and uncovered ones; mutants that did not compile and ignored ones are left out. Each survivor is listed by file, line and column, with what the mutation replaced the code with. The command only reports: survivors do not make it fail, and it exits 1 only when the tool fails or leaves no report.

## Turn a survivor into a test

1. Open the file at the line and ask what behaviour the mutation changes (for `<=` in place of `<`, the case at the boundary).
2. Write a test that passes with the real code and fails with the mutation.
3. Run the command again on that file; the mutant should be killed.

A survivor that only changes a log wording, or code that cannot be reached, needs no test; say why in the pull request. Stryker rewrites the source, so a test that reads source text is skipped when `KIT_MUTATION_RUN=1` is set, as the webhook handler source check is.

## Limits per folder

The score alone says little, so the limit is a count: the most survivors (mutants that survived or that no test covers) that the tests of a folder of `src` may leave, written in `mutation-limits.json` with the rule. Each limit is the count of the first measured run plus 3, rounded up to the next 10, so it is a ratchet: it catches growth and does not ask anyone to fix old code first.

```sh
npm run mutation:limits
```

reads the report of the last run (`reports/mutation/mutation.json`, or `--report <file>`) and prints each folder's survivors against its limit, with `over limit` where it is, and `not in this report` (never zero) for a folder that the report has no file of. It only reports: it writes nothing and exits 0. There is no `--enforce`: whether a check ever fails on it is the owner's later choice. A limit means something only for a run of the whole folder, so it is read from the full weekly run of the folders, not from a pull request run, which mutates the changed files only.

## A before and after

Two runs on the 19 files of `src/webhook` and `src/subscriptions` that have mutable code, the second after new tests for survivors in two files. Both started from an empty incremental file and took under five minutes with two workers.

| Run                  | Mutants | Killed | Survived | No test covers them |
| -------------------- | ------- | ------ | -------- | ------------------- |
| before the new tests | 1527    | 1298   | 225      | 4                   |
| after the new tests  | 1527    | 1311   | 212      | 4                   |

The survivor lists are a place to look, not a list of faults; most of what is left is error message wording and conditions that the next check makes the same.
