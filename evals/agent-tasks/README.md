# Agent task evaluation

Does the guidance in this repository (`AGENTS.md`, `okf/`, `skills/`, `CONTRIBUTING.md`) change what an agent does with a real task? This is a small set of tasks and a runner that attempts each one with the guidance present and with it removed, and counts what happened, so that lines that change nothing can be cut.

## A task

Each folder under `tasks/` holds:

- `task.json`: the id, a title, the prompt, the starting commit, the files the task may touch (`scope`; a name ending in `/` allows a folder) and the checks.
- `setup.patch`: a one-line regression in `src/`, applied to the starting commit. Each one was chosen because the existing tests do not notice it.
- `hidden.test.mjs`: the test that decides whether the regression was fixed. It fails with the patch and passes without it.

The prompt describes the symptom, never the code change.

## What a run does

1. A fresh working copy is made from the starting commit alone (`git archive`: no history, no `evals/` folder, so no hidden test), the patch is applied and committed as the base. In the plain arm the guidance files are removed.
2. The agent works in that folder with four tools: read a file, write a file, list a folder, and run one of three fixed commands (the tests of given test files, the type check, the repository check). No shell, no git, no network, no path outside the folder. A test lists exactly what is allowed.
3. The agent ends with a commit message. Its changes are committed and graded:
   - **hidden**: the hidden test passes (it is copied in now and removed again);
   - **suite**: the whole test suite passes;
   - **commit check clean**: the repository's own commit check and hygiene check pass on the agent's commit;
   - **in scope**: every changed file is one the task allows.
4. Steps are the number of model turns the agent used (at most 25).

The only difference between the arms is the guidance files. In the guided arm the first message also says that an `AGENTS.md` exists and is to be followed. Nothing in the agent's instructions mentions commit format, tests or style.

## Run it

```sh
npm run eval:tasks
```

runs the offline gate and needs no model. The reference agent (the patch in reverse, the hidden test as its own test, a commit message in the repository's format) must pass every check of every task, and the null agent (no change) must fail every hidden test. It takes about two minutes.

```sh
node evals/agent-tasks/run.mjs --agent local --model <name> --arm both --repeats 3 --time-limit-min 90
```

runs a model served by Ollama on this machine (the address is fixed to this machine; nothing else is contacted) on every task in both arms. `--tasks id,id` picks tasks, `--arm guided|plain` one arm. Runs go one at a time, repeat by repeat, so that stopping at the time limit leaves balanced data, and the run stops if the model fails to answer three times in a row. It writes `results.json` and `table.md` under `results/`, which is not committed. `--summarise <results.json>` prints a saved table again.

A real run uses the processor and takes a long time: start it through the heavy-run wrapper of the working machine, one at a time, and not together with the emulator or the mutation run.

## Reading the table

Every cell is a count (`2 of 3`), never a percentage. A handful of tasks and a few runs of one small model show a signal, not a conclusion: one run more or less changes a cell, and the spread between repeats can be as large as the gap between the arms. Steps are listed for each run.

## Limits

- Nine tasks of one kind (a small regression in a boundary or a condition), all at one starting commit. They say little about larger work.
- The commit check is a set of patterns (subject wording, size, tests with code): it catches common failures and cannot judge a commit.
- The agent loop is small and its own protocol matters as much as the model. A different loop or model can give a different picture.
- The tasks are pinned to one commit and keep working whatever happens to the code later, but they stop describing the current code: add new tasks rather than editing the old ones.
- Editing the guidance to raise a score makes the tasks less useful.

## Add a task

1. Apply a one-line regression to a file in `src/` and save it with `git diff` as `setup.patch`.
2. Write `hidden.test.mjs` so that it fails with the patch and passes without it. It is copied to `test/hidden-<id>.test.mjs` of the working copy, so its imports are written for that place.
3. Write `task.json` with a prompt that describes the symptom, then run `npm run eval:tasks`.
