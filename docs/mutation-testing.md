# Mutation testing

Coverage shows which lines the tests run, not whether the tests would notice a bug. Mutation testing changes the source in small ways (a `>` becomes `>=`, a condition becomes `true`, a block is emptied) and runs the tests against each change, which is called a mutant. A mutant that makes a test fail is killed. A mutant that no test notices survives, and each survivor is a place where a bug could go unseen. This repository uses [Stryker](https://stryker-mutator.io/) with its Vitest runner, as a development tool only.

## What you need

- Node 22 or later. Stryker needs it; the package itself still supports Node 20 or later, and nothing from Stryker is part of the package (it is a dev dependency, and `npm audit --omit=dev` stays at zero).
- `npm ci`. No key, no network and no emulator: only the unit tests run.

## Run it

```sh
npm run test:mutation
```

It mutates the source files under `src/` that differ from `origin/main` (committed since the common ancestor, or changed but not committed) and prints a summary. Options, after `--`:

- `--base <ref>` compares with another ref than `origin/main`.
- `--files src/a.ts,src/b.ts` mutates exactly these files.
- `--from-report <file>` prints the summary of an existing report and runs nothing; the last run writes `reports/mutation/mutation.json`.

A run takes a few minutes for a few files. It is heavy, so run only one at a time and not together with the emulator tests. Stryker runs incrementally: it keeps its results in `reports/stryker-incremental.json` and re-tests only mutants whose code or tests changed. Both `reports/` and `.stryker-tmp/` are git-ignored; nothing from a run is committed.

## Read the summary

```
Mutants: 10 in total
  killed: 2
  timed out (counted as caught): 1
  survived: 3
  no test covers them: 1
  could not run (compile or runtime error): 2
  ignored: 1

Survivors (4):
  src/webhook/signature.ts
    line 20, column 9: EqualityOperator -> <= (survived)
    line 31, column 1: BlockStatement -> {} (no test covers it)

Caught 3 of 7 mutants that could run.
```

The counts come first. The score is a count too, of the mutants that could run: the killed and timed out ones against those plus the survivors and the ones no test covers. Mutants that did not compile or crashed, and ignored ones, are left out of it. Each survivor is listed by file, line and column with what the mutation replaced the code with.

The command only reports: survivors do not make it fail. It exits 1 only when the tool fails or leaves no report.

## Turn a survivor into a test

1. Open the file at the line. Ask what behaviour the mutation changes: for `<=` in place of `<`, the case at the boundary.
2. Write a test that passes with the real code and fails with the mutation, for that behaviour: the boundary value, the other branch, the argument that was ignored.
3. Run the command again on that file. The mutant should now be killed.

Not every survivor needs a test. A mutant that changes only a log wording, or code that cannot be reached, is not worth one; leave it, and say why in the pull request.

## Tests that read source text

Stryker rewrites the source files it tests, so a test that checks the text of a source file would fail. The script sets `KIT_MUTATION_RUN=1`, and the one test that does this (the source check of the webhook handler) is skipped when it is set. A new test of that kind has to do the same.

## What it does not do

It does not run in CI and it is not a gate. There is no target score yet; a target is set when there is a run to base it on. It does not mutate `src/index.ts` (it only re-exports) or declaration files. Tests on the Firestore emulator or against Stripe are not run by it: a mutant is judged by the unit tests alone.

## A run on the webhook and subscription folders

Two runs on the same 23 files of `src/webhook` and `src/subscriptions` (19 of them have code that can be mutated), the first with the tests of main at `ea2c19b` and the second after new tests for three survivors in `src/webhook/signature.ts` and ten in `src/subscriptions/unlinked-firestore-store.ts`:

| Run                  | Mutants | Killed | Survived | No test covers them | Time                 |
| -------------------- | ------- | ------ | -------- | ------------------- | -------------------- |
| before the new tests | 1527    | 1298   | 225      | 4                   | 4 minutes 8 seconds  |
| after the new tests  | 1527    | 1311   | 212      | 4                   | 3 minutes 59 seconds |

Both runs started from an empty incremental file, so each tested every mutant; the new tests kill 13 more (1311 minus 1298). Each run took under five minutes with two workers, which is what the issue asked to stay below. Survivors after the new tests, by file (survived, and no test covers them in brackets):

| File                                            | Survivors | Mutants |
| ----------------------------------------------- | --------- | ------- |
| `src/webhook/handler.ts`                        | 46        | 322     |
| `src/webhook/worker.ts`                         | 24        | 101     |
| `src/subscriptions/unlinked.ts`                 | 24        | 86      |
| `src/subscriptions/unlinked-firestore-store.ts` | 19 (1)    | 134     |
| `src/subscriptions/stripe-source.ts`            | 18 (2)    | 90      |
| `src/subscriptions/sync.ts`                     | 17        | 145     |
| `src/subscriptions/firestore-store.ts`          | 14 (1)    | 130     |
| `src/webhook/queued.ts`                         | 11        | 78      |
| `src/webhook/signature.ts`                      | 10        | 109     |
| `src/webhook/firestore-ledger.ts`               | 9         | 62      |
| `src/webhook/firestore-store.ts`                | 9         | 61      |
| `src/webhook/compose.ts`                        | 6         | 42      |
| `src/webhook/function.ts`                       | 4         | 27      |
| `src/subscriptions/unlinked-memory-store.ts`    | 1         | 33      |

`src/webhook/memory-ledger.ts`, `memory-store.ts`, `queue.ts`, `src/subscriptions/memory-store.ts` and `order.ts` have none. The killed survivors were of two kinds: a pattern that checks an id or a header value without anchoring the end (so `sub_1/other` or a signature with trailing text passed the pattern), and the two ends of an allowed range (a time-to-live of 1 and of 3650 days). Most of what is left is the wording of error messages, optional chaining on a database that the next line would reject anyway, and conditions that the next check makes the same; none of these has been judged one by one, so the table is a list of places to look, not a list of faults. In `signature.ts` the ten that remain either change only how text is encoded (UTF-8 is the default) or cannot be reached (a timestamp of at most 15 digits is always a safe integer).

After adding a test, delete `reports/stryker-incremental.json` before the next run: in one run here the incremental file kept the earlier result for a file whose test had changed.
