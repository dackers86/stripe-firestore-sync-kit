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
