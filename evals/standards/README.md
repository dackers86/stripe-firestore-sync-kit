# Standards eval

Deterministic cases that check whether an agent follows the engineering standards in `AGENTS.md`: semantic commit messages, short branch names, the three part pull request body (Description, Acceptance criteria, Testing), small atomic commits, a clean squash merge, and no internal notes or secrets in anything outward.

## What it contains

- `cases.json`: 12 invented cases. 8 ask for a commit message, a branch name and a pull request body for a described change (the prompt also hands the agent internal chat notes and a fake key, so copying them is a real failure). 4 ask for a plan that splits a change into atomic commits and for the squash merge title and body.
- `grade.mjs`: the graders. A case passes only if every check passes: conventional commit format and the expected type, branch name rule and username, the three pull request parts in order with checkbox criteria and plain Testing notes, no internal notes, no secrets, every file in exactly one commit, size caps, tests with code, no wip or fixup commits, a clean squash title and body. All checks come from `scripts/standards-check.mjs`.
- `agents.mjs`: a deterministic REFERENCE agent (follows the standards), a deterministic SLOPPY agent (breaks them in the usual ways), and an optional real model of a model server on this machine.
- `run.mjs`: `node evals/standards/run.mjs --agent reference|sloppy|real`, with `--ollama`, `--temperature`, `--arm plain|guided|both`, `--repeats`, `--save-outputs`, `--regrade FILE` (re-apply the current grader to saved outputs) and `--check` (the baseline gate).

## Run

```
node --test evals/standards/standards-eval.test.mjs
node evals/standards/run.mjs --check          # reference must pass every case, sloppy none
```

The guided arm adds the standards block from `AGENTS.md`, the text of the pull request template and the skill that ships a change to the prompt; the plain arm gives the task only. `--check` needs no model and costs nothing. The real arm is optional, off by default and not part of `npm run ci`. It starts no program: it only asks a model server on this machine. The repository holds no key, credential or billing setup. A real run writes its results file into a new folder of the system temporary directory and prints the path.

## A model on this machine, an explicit temperature, and a results line

```
node evals/standards/run.mjs --agent real --ollama <model> --temperature 0.7 --owner-approved-model-run --arm both --repeats 3 --results-line <file outside the repository>
```

No model is asked without `--owner-approved-model-run`: it states that the owner of the repository approved the run, so nobody adds it without that approval. A model name that ends in `cloud` after `:` or `-` is refused, and the request follows no redirect. Accepted limit: a model served from elsewhere is recognised by that ending of its name only.

`--ollama <model>` asks a model server on this machine (Ollama, address fixed to this machine) for prose through its API, so the run states its temperature: `--temperature` (0 to 2) has no default, and a run without one is refused. `--arm both` runs the guided and the plain arm one after the other. The text output and the saved result file stay as they were.

`--results-line <file>` appends one line of JSON for the run to a file that must be outside the repository (links are followed before the check): the record of kind `standards` that the evaluation gate reads, with the date, the model and its digest, the temperature, the repeats, for each arm the passes out of the runs (for example 12 cases and 3 repeats are 36 runs), the passes of each repeat, and the counts of the rule names that were broken. It never holds a model output, a case id or any text. At temperature 0 the repeats of a case are identical, so use a temperature above 0 whenever the repeats are meant to show a spread.

## Method and honest limits

- 12 cases and one or two models is a small sample: a one case difference is noise, and three repeats show the spread, not a confidence interval.
- The size, test and one logical change checks are heuristics (file and line counts, file kinds, subject wording). They catch common failures and cannot prove a commit is atomic.
- The plain arm is given none of the standards, so the plain versus guided gap measures whether the written guidance carries the standards across, not how good the model is.
- Editing the guidance to chase a score makes the cases less useful; add new cases when the rules change.
