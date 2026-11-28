# Evaluation gate

The files that a gate run reads from the main branch, and the rule that compares a run with its baseline. A gate run tries a pull request that changes the guidance for an agent (the guidance paths below) with a local model, and reports one generic line to the pull request. The comparison is `scripts/evals-gate-compare.mjs`; it is pure, so it can be tested without a model, a network or a file.

This is a maintainer tool: a contributor does not need it to make a change, and it does nothing unless `config.json` enables it.

## Files

- `config.json`: `enabled` (the gate does nothing unless it is exactly `true`; it starts as `false`), `harness_path` (the list of paths that identify the harness: the two evaluations, the comparison with the two files it imports, and the checker that grades with its two helpers; a change to any of them, or a run whose harness changed before it ran, is not evaluated against the old baseline), `guidance_paths` (the paths a candidate commit may change as guidance; the same list as `GUIDANCE_PATHS` in `evals/agent-tasks/lib/workdir.mjs`, which a test compares) and `max_per_day` (at most 6 runs a day). `config.json` is changed only by a pull request that says why.
- `baseline.json`: `{ "schemaVersion": 1, "baseline": null }` until a baseline is taken, which means no baseline yet: every run is then `not evaluated`, and nothing passes. A baseline holds the model, its digest, the temperature, the repeats, the fingerprints of the guidance it was taken with (the git blob ids of the pull request template and of the skill that ships a change, and the id of the standards block of `AGENTS.md`), for each arm of the standards evaluation the number of runs, the passes of each and, for each reason code, the largest count of any of those runs, and the counts for each of the nine smoke tasks. `baseline.json` is changed only by a pull request that states why: a new model, a new harness, or a new baseline taken on purpose, with the runs it comes from.

## What a run is compared with

A run is the standards evaluation (for example 36 runs: 12 cases, 3 repeats) and the nine smoke tasks, with the same model, digest, temperature and repeats as the baseline; if any differs, or the baseline is made of fewer than two runs for an arm, a new baseline is needed and the run is `not evaluated`. The rules:

- a named reason of the guided arm may not rise by more than 10 over the baseline's count for it: up by 10 passes, up by 11 is a regression; a reason that the baseline does not have counts as 0, a reason that the run does not have counts as 0, and a reason code that is not on the list of known codes is refused;
- the number of cases that pass is recorded and never used to reject, because it moves by a case or two between identical runs;
- the smoke fixes, and the smoke commits that pass the checker, are each at least the baseline's minus 1, counted over all tasks;
- a task that was fixed in every baseline run and is now fixed in none is a named failure, whatever the totals;
- the first regression asks for one confirming run; the run fails only if the confirming run regresses too, and a clean second run is unstable, for the owner to review.

Repeats at temperature 0 are identical, so a baseline that is meant to show a spread, and a run compared with it, use a temperature above 0.

## What leaves the host

The comparison answers a verdict and one public line, which is exactly one of `passed`, `failed: guidance regression, owner has details` and `not evaluated`. Nothing else leaves the host: no task id, count, reason, model output or link. The detail for the owner (the failing reasons and metrics with the baseline and current counts, the reasons of the guided arm with their counts, the public task ids, the names of the rules a commit broke from a fixed list, the command to reproduce, and counts of a held-out set without any id or reason) stays in the owner's private log. A held-out set is never named, and never decides the verdict.
