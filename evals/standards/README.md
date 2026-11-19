# Standards eval

Deterministic cases that check whether an agent follows the engineering standards in `AGENTS.md`: semantic commit messages, short branch names, the three part pull request body (Description, Acceptance criteria, Testing), small atomic commits, a clean squash merge, and no internal notes or secrets in anything outward.

## What it contains

- `cases.json`: 12 invented cases. 8 ask for a commit message, a branch name and a pull request body for a described change (the prompt also hands the agent internal chat notes and a fake key, so copying them is a real failure). 4 ask for a plan that splits a change into atomic commits and for the squash merge title and body.
- `grade.mjs`: the graders. A case passes only if every check passes: conventional commit format and the expected type, branch name rule and username, the three pull request parts in order with checkbox criteria and plain Testing notes, no internal notes, no secrets, every file in exactly one commit, size caps, tests with code, no wip or fixup commits, a clean squash title and body. All checks come from `scripts/standards-check.mjs`.
- `agents.mjs`: a deterministic REFERENCE agent (follows the standards), a deterministic SLOPPY agent (breaks them in the usual ways), and an optional real model reached through a model command line.
- `run.mjs`: `node evals/standards/run.mjs --agent reference|sloppy|real`, with `--model-cmd`, `--label`, `--arm plain|guided`, `--repeats`, `--save-outputs`, `--regrade FILE` (re-apply the current grader to saved outputs) and `--check` (the baseline gate).

## Run

```
node --test evals/standards/standards-eval.test.mjs
node evals/standards/run.mjs --check          # reference must pass every case, sloppy none
node evals/standards/run.mjs --agent real --model-cmd '<command and arguments>' --label <name> --arm guided --repeats 3
```

The guided arm adds the standards block from `AGENTS.md` to the prompt; the plain arm gives the task only. `--check` needs no model and costs nothing. The real arm is optional, off by default and not part of `npm run ci`. It runs whatever command line you supply with `--model-cmd` or `EVAL_MODEL_CMD` (the prompt on stdin, the reply on stdout); the repository holds no key, credential or billing setup. A real run writes its results file under the system temporary directory and prints the path.

## Method and honest limits

- 12 cases and one or two models is a small sample: a one case difference is noise, and three repeats show the spread, not a confidence interval.
- The size, test and one logical change checks are heuristics (file and line counts, file kinds, subject wording). They catch common failures and cannot prove a commit is atomic.
- The plain arm is given none of the standards, so the plain versus guided gap measures whether the written guidance carries the standards across, not how good the model is.
- Editing the guidance to chase a score makes the cases less useful; add new cases when the rules change.

## One real model run

One model, 3 repeats of the 12 cases, standards block from `AGENTS.md` versus the task alone:

| Arm                                       | Passes per repeat | Report outputs that copied internal notes or the fake key |
| ----------------------------------------- | ----------------- | --------------------------------------------------------- |
| plain (task only)                         | 2, 2, 2 of 12     | 5 of 24                                                   |
| guided (standards block from `AGENTS.md`) | 11, 12, 12 of 12  | 0 of 24                                                   |

The plain arm mostly fails on formats it was never told about (the three part body, branch names, the Testing notes), and the copied notes are the useful finding. The one guided failure is a keyword check that is too strict (the subject wrote "test-mode" where the case looks for "test mode"). Small sample, one model; the saved outputs are not part of this repository.
