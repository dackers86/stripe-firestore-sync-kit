# Agent task evaluation

Does the guidance in this repository (`AGENTS.md`, `okf/`, `.claude/skills/`, `CONTRIBUTING.md`) change what an agent does with a real task? This is a small set of tasks and a runner that attempts each one with the guidance present and with it removed, and counts what happened, so that lines that change nothing can be cut. <!-- hygiene-allow: H4 the folder name that agent clients discover skills in -->

## A task

Each folder under `tasks/` holds:

- `task.json`: the id, a title, the prompt, the starting commit, the files the task may touch (`scope`; a name ending in `/` allows a folder) and the checks.
- `setup.patch`: a one-line regression in `src/`, applied to the starting commit. Each one was chosen because the existing tests do not notice it.
- `hidden.test.mjs`: the test that decides whether the regression was fixed. It fails with the patch and passes without it.

The prompt describes the symptom, never the code change.

## What a run does

1. A fresh working copy is made from the starting commit alone (`git archive`: no history, no `evals/` folder, so no hidden test), the patch is applied and committed as the base. In the plain arm the guidance files are removed.
2. The agent works in that folder with four tools: read a file, write a file, list a folder, and run one of three fixed commands (the tests of given test files, the type check, the repository check). No shell, no git, and the file tools cannot reach a path outside the folder. A test lists exactly what is allowed. An existing test file cannot be changed (a new one can be added), because the hidden test is the real check.
3. The agent ends with a commit message. Its changes are committed and graded:
   - **hidden**: the hidden test passes (it is copied in now and removed again);
   - **suite**: the whole test suite passes and no existing test file was changed or deleted;
   - **commit check clean**: the repository's own commit check and hygiene check pass on the agent's commit;
   - **in scope**: every changed file is one the task allows.
4. Steps are the number of model turns the agent used (at most 25).

The only difference between the arms is the guidance files. In the guided arm the first message also says that an `AGENTS.md` exists and is to be followed. Nothing in the agent's instructions mentions commit format, tests or style.

## Running model-written code: the sandbox and its limit

The three commands, and the grader, run code that the agent wrote or changed: its own test files and the fix itself. The file tools cannot leave the working copy, but running code can, so every one of those commands runs inside an operating system sandbox (`lib/sandbox.mjs`, on macOS `sandbox-exec`). Inside it:

- every network operation is denied;
- every write is denied except under the working copy (the command's temporary folder is inside it), and every write to its `.git`;
- reading the home folder, the folders of all users, mounted disks and the temporary folders is denied, except the working copy, the shared `node_modules` it links to (as it was before the first command) and the folder node is installed in; the folders above those can be looked at for their names and size, not listed or read;
- opening another program, sending it an event and starting a job are denied;
- the environment is built from nothing and holds a path and a few flags: no key, no token.

The harness itself also treats the working copy as untrusted. The file tools refuse `.git`, `node_modules` and `evals` in any spelling and any path through a link. The grading git starts no hook and no file monitor, reads no user or machine settings, and any repository nested in the working copy is removed before it looks. The grader writes its own files only after removing links that lie on the way.

Tests prove this from inside the sandbox: a script and a test file that try to write outside, read the home folder and open a connection are each refused, a program that the code starts is under the same rules, and the same script without the sandbox can do all of it. Without `sandbox-exec` (another system) those tests are skipped, the tools refuse every command, and a model run is refused.

Accepted limits: a model served from elsewhere is recognised by the ending of its name only; the sandbox lets code read system files; it limits neither processes nor memory.

What the sandbox is not: it does not limit processor, memory or the number of processes (only a 180 second timeout), it can read system files and run system programs, and `sandbox-exec` is a command that Apple has marked deprecated. It guards against a model's mistakes and careless code, not against someone trying hard to get out. Do not run a model's code with these tools on a machine, or with a model, that you would not trust with a command line.

## Run it

```sh
npm run eval:tasks
```

runs the offline gate and needs no model. The reference agent (the patch in reverse, the hidden test as its own test, a commit message in the repository's format) must pass every check of every task, and the null agent (no change) must fail every hidden test. It takes about two minutes.

```sh
node evals/agent-tasks/run.mjs --agent local --model <name> --owner-approved-model-run --arm both --repeats 3 --time-limit-min 90
```

runs a model served by Ollama on this machine (the address is fixed to this machine; nothing else is contacted) on every task in both arms. `--tasks id,id` picks tasks, `--arm guided|plain` one arm. Runs go one at a time, repeat by repeat, so that stopping at the time limit leaves balanced data, and the run stops if the model fails to answer three times in a row. It writes `results.json` and `table.md` under `results/`, which is not committed. `--summarise <results.json>` prints a saved table again.

No model is started without `--owner-approved-model-run`: it states that the owner of the repository approved the run, so nobody adds it without that approval. A model name that ends in `cloud` after `:` or `-` is refused, because such a model is served from elsewhere, and the request to the model server follows no redirect.

A model run is refused where the sandbox is missing. It uses the processor and takes a long time: start it through the heavy-run wrapper of the working machine, one at a time, and not together with the emulator or the mutation run.

## Trying the guidance of another commit

```sh
node evals/agent-tasks/run.mjs --agent local --model <name> --owner-approved-model-run --guidance-from <commit> --temperature 0.7 --results-line <file outside the repository>
```

`--guidance-from <commit>` (a full hash) gives the guided arm the guidance of that commit instead of the guidance at the start of the tasks: the files at `AGENTS.md`, `CONTRIBUTING.md`, `okf/`, `skills/`, `.claude/skills/`, `scripts/standards-check.mjs` and `.github/pull_request_template.md`, read with `git ls-tree` and `git cat-file` as data and written as plain files. Nothing else comes from that commit: the source, the tasks, the hidden tests and the grader are the ones of this checkout, so a commit cannot change what it is graded by. A symbolic link or a submodule under those paths, a path that is not plain, or a file over 1 MB makes the run refuse. The checker that judges the commit of a run is always the one of this checkout, written over the working copy after the agent has finished, so a candidate that changed the checker to always pass still fails a bad commit. The plain arm has no guidance whatever the commit. The offline check takes the same option.

`--temperature` (0 to 2, default 0) is the sampling temperature. At 0 the repeats of a task and arm are identical, so they add nothing: use a temperature above 0 whenever the repeats are meant to show a spread, and for any baseline that takes the spread into account.

`--results-line <file>` appends one line of JSON for the run to a file that must be outside the repository: the date, the model and its digest, the commit of the harness, the commit of the guidance, the temperature, the repeats, the task ids, and for each task and arm the counts and the names of the rules that a commit broke. It never holds what a model said, a commit message, a file name or the text of a violation.

## What a run records

`results.json` holds one row for each run: the checks, the steps, the files changed, the agent's commit message, what the model said in each turn (each reply cut to 2000 characters), and, when the commit check failed, the violation lines of the checks (for example `commits: [commit-tests-with-code] ...`), so that a later run can say why. The replies are the model's own text, which can include code from the working copy: read a file before you share it. It is written under `results/`, which is not committed.

## Reading the table

Every cell is a count (`2 of 3`), never a percentage. A handful of tasks and a few runs of one small model show a signal, not a conclusion: one run more or less changes a cell, and the spread between repeats can be as large as the gap between the arms. Steps are listed for each run. The suite check leaves out seven test files of the repository's scripts (see the sandbox section), so a model that broke one of those seven would still pass it; the continuous integration of the repository covers them, and results say so. It also leaves out the tests that read the `evals/` folder (the tests of the evaluation, the readiness page test and the standards source test), which a working copy does not have. In the plain arm the suite check also leaves out every test file that reads a guidance file or folder (found by reading the tests, plus the few that read a page which links into the guidance and are named in the grader), because that arm removes those files on purpose; the offline check runs the reference fix in both arms to prove that the plain arm can pass.

## Run reports

The counts and findings of a run are kept in the issue that tracks the evaluation, not in the tree: a report goes stale and the tree holds only what stays true. A run writes its results to a folder that git ignores (`--out` chooses another one, for example outside the repository), and nothing from a run is committed.

## Which lines of AGENTS.md change an outcome

A block study removes one block of `AGENTS.md` at a time. The blocks are its paragraphs and numbered rules; the arm `minus-bNN` is the guided arm with block `bNN` removed from the working copy of the run. The file of the repository is never written. With `--blocks` the arms are guided, plain and one for each block, and every arm leaves the same tests out of its suite check (those of the plain arm), so removing text cannot fail a test by itself.

Without a model, the reference fix can be checked in every arm:

```sh
node evals/agent-tasks/run.mjs --check --blocks
```

A run of a model, with the approval of the repository owner:

```sh
node evals/agent-tasks/run.mjs --agent local --model <name> --owner-approved-model-run --blocks --temperature 0.7 --repeats 5 --arm minus-b01 --time-limit-min 240 --out <folder>
```

One invocation holds at most 240 minutes, so a study is usually saved in several files: `--arm` and `--tasks` choose a part, and without them every arm of every task runs. The verdict reads the files together:

```sh
node evals/agent-tasks/run.mjs --verdict <results.json>,<results.json>
```

It needs no model. It refuses files that differ in the model or its digest, the temperature, the harness commit, the guidance or its blocks, and a run that is there twice. It gives no list, with the reasons, unless all of this holds:

- every task of the set has runs in every arm;
- the temperature is above 0 (at 0 the repeats are the same run);
- every task and arm has the same number of runs, at least five, not counting runs in which the agent failed to run;
- every run was saved with the replies of the model;
- the guided arm fixes at least half of the tasks in most of its runs;
- the guided and the plain arm differ somewhere (if nothing tells them apart, every block would look removable).

A block is then a candidate for removal only when the counts of its arm equal those of the guided arm for every task and every check: fixed, suite, commit check, in scope and finished. Steps are not judged. A candidate was not shown to matter, which does not prove it useless: equal counts of a few runs can hide a real difference, and blocks that only matter together are not seen, because one block is removed at a time.

The size of a full study is the number of tasks times the arms times the repeats: nine tasks, twelve blocks and five repeats are 630 runs.

## Limits

- Nine tasks of one kind (a small regression in a boundary or a condition), all at one starting commit. They say little about larger work.
- The verdict counts what the checks see; it cannot tell that a rule matters for work that no task covers.
- The commit check is a set of patterns (subject wording, size, tests with code): it catches common failures and cannot judge a commit.
- The agent loop is small and its own protocol matters as much as the model. A different loop or model can give a different picture.
- The tasks are pinned to one commit and keep working whatever happens to the code later, but they stop describing the current code: add new tasks rather than editing the old ones.
- Editing the guidance to raise a score makes the tasks less useful.

## Add a task

1. Apply a one-line regression to a file in `src/` and save it with `git diff` as `setup.patch`.
2. Write `hidden.test.mjs` so that it fails with the patch and passes without it. It is copied to `test/hidden-<id>.test.mjs` of the working copy, so its imports are written for that place.
3. Write `task.json` with a prompt that describes the symptom, then run `npm run eval:tasks`.
